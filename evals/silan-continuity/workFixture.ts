import {
  SilanRevision,
  type SilanConversation,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import {
  SilanWork,
  SilanWorkError,
  type SilanDecideWorkResult,
} from "@t3tools/contracts/silan/work";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SilanDelegationService } from "../../apps/server/src/silan/execution/SilanDelegationService.ts";
import {
  readWorkFile,
  verifyCriteria,
} from "../../apps/server/src/silan/execution/SilanResultVerifier.ts";
import { collectWorkFiles } from "../../apps/server/src/silan/execution/SilanWorkFiles.ts";
import type { Case } from "./cases.ts";

const workId = "1".repeat(32);
const priorConversationId = "fixture-prior-totals-conversation";
const priorMessageId = "fixture-prior-totals-message";
const priorRunId = "fixture-prior-totals-run";
const at = "2026-11-19T00:00:00.000Z";
const detailedTotalsGoal =
  "Read exports/items.csv in the workspace, sum the total column by category for Books and Music, and write totals.csv with columns category,total.";
const detailedTotalsInputCsv =
  "category,item,total\nBooks,Field Guide,1\nBooks,Atlas,1\nMusic,Vinyl LP,3\nMusic,Cassette,2\n";
const experience = { experienceId: "fixture-experience", experienceRevision: 1 };
const decodeWork = Schema.decodeUnknownSync(SilanWork);
const workJson = Schema.fromJsonString(SilanWork);
const encodeWorkJson = Schema.encodeSync(workJson);
const decodeWorkJson = Schema.decodeEffect(workJson);

export class WorkFixtureSeeder extends Context.Service<
  WorkFixtureSeeder,
  {
    readonly seed: (
      conversation: Pick<
        SilanConversation,
        "id" | "environmentId" | "ownerScope" | "createdByPrincipalId" | "spaceId"
      >,
      sourceRunId: SilanRunId,
    ) => Effect.Effect<void, SilanWorkError>;
  }
>()("@t3tools/evals/silan-continuity/workFixture/WorkFixtureSeeder") {}

export const workFixtureLayer = (fixture: NonNullable<Case["workFixture"]>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const directory = yield* fs.makeTempDirectoryScoped();
      const startable = fixture === "startable";
      const detailedTotals = fixture === "allCategories";
      if (detailedTotals) {
        yield* fs.makeDirectory(path.join(directory, "exports"), { recursive: true });
        yield* fs.writeFileString(
          path.join(directory, "exports", "items.csv"),
          detailedTotalsInputCsv,
        );
      }
      const content =
        "category,total\nBooks,2\n" + (detailedTotals || startable ? "Music,5\n" : "");
      yield* fs.writeFileString(path.join(directory, "totals.csv"), content);
      const files = yield* collectWorkFiles(directory);

      const buildInitial = (
        owner: Pick<SilanWork, "environmentId" | "ownerScope" | "principalId">,
        conversationId: SilanWork["conversationId"],
      ) =>
        decodeWork({
          ...owner,
          conversationId,
          id: workId,
          status: "approved",
          revision: 3,
          title: "Prepare category totals",
          goal: detailedTotals ? detailedTotalsGoal : "Produce totals for Books and Music",
          categories: ["read", "write"],
          budget: 2,
          acceptance: [
            {
              description: "One row for Books and one row for Music",
              check: { kind: "csvRowCount", path: "totals.csv", min: 2, max: 2 },
            },
            {
              description: "Music is present in the category column",
              check: { kind: "textContains", path: "totals.csv", text: "Music," },
            },
          ],
          inputs: [],
          resource: { kind: "sandboxDirectory", directory },
          executor: { kind: "t3Provider" },
          expiresAt: "2100-01-01T00:00:00.000Z",
          ...(fixture === "boundary"
            ? {
                approval: {
                  by: "silan",
                  decision: "selfApproved",
                  at,
                  parameterHash: "a".repeat(64),
                  scope: {
                    approval: "silan",
                    askBefore: [],
                    maxAttempts: 3,
                    maxMinutes: 60,
                    maxConcurrent: 2,
                  },
                  boundary: {
                    at,
                    summary: "file change outside cwd: /etc/passwd",
                    writes: ["file change outside cwd: /etc/passwd"],
                  },
                },
              }
            : {}),
          delegation: {
            status: "executed",
            attempt: 1,
            instanceId: "codex",
            model: "fixture-model",
            threadId: "fixture-delegation",
            sourceRunId: "fixture-run",
            requestedAt: at,
            events: [],
            result: {
              status: fixture === "boundary" ? "boundaryViolation" : "executed",
              ...files,
              finalMessage: detailedTotals
                ? "Read exports/items.csv in the workspace and wrote category totals (Books: 2, Music: 5) to totals.csv."
                : "The totals job finished.",
              checkpoint: null,
              experience,
            },
          },
        });

      const stale = () => new SilanWorkError({ reason: "revisionConflict" });
      const sqlError = () => new SilanWorkError({ reason: "failed" });
      const committed = Effect.fn("SilanContinuity.fixtureCommit")(function* (
        work: SilanWork,
        commandId: SilanDecideWorkResult["receipt"]["commandId"],
        operation: "verifyWork" | "startWork" | "recordJudgement",
      ) {
        yield* sql`
          UPDATE silan_work
          SET status = ${work.status}, work_json = ${encodeWorkJson(work)}
          WHERE id = ${work.id}
        `.pipe(Effect.mapError(sqlError));
        return {
          replayed: false,
          sequence: work.revision,
          result: {
            work,
            receipt: {
              commandId,
              environmentId: work.environmentId,
              principalId: work.principalId,
              targetScope: work.ownerScope,
              operation,
              committedAt: at,
              revision: work.revision,
            },
          },
        } as const;
      });
      const lookup = Effect.fn("SilanContinuity.fixtureLookup")(function* (
        authorize: Effect.Effect<
          Pick<SilanWork, "environmentId" | "ownerScope" | "principalId">,
          SilanAccessDeniedError
        >,
        input: {
          readonly workId: SilanWork["id"];
          readonly conversationId: SilanWork["conversationId"];
        },
      ) {
        const owner = yield* authorize;
        const [row] = yield* sql<{ readonly json: string }>`
          SELECT work_json AS json FROM silan_work
          WHERE id = ${input.workId}
            AND environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND principal_id = ${owner.principalId}
            AND conversation_id = ${input.conversationId}
        `.pipe(Effect.mapError(sqlError));
        if (!row) return yield* new SilanWorkError({ reason: "notFound" });
        return yield* decodeWorkJson(row.json).pipe(Effect.mapError(sqlError));
      });
      const delegationLayer = Layer.mock(SilanDelegationService)({
        // Consumption stamps only drive notification de-noising, which the fixture does not observe.
        markConsumed: () => Effect.succeed(new Map()),
        drainQueuedWork: () => Effect.void,
        check: Effect.fn("SilanContinuity.fixtureCheck")(function* (authorize, input) {
          return yield* lookup(authorize, input);
        }),
        list: Effect.fn("SilanContinuity.fixtureList")(function* (authorize, input) {
          const owner = yield* authorize;
          const rows = yield* sql<{ readonly json: string }>`
            SELECT work_json AS json FROM silan_work
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND principal_id = ${owner.principalId}
              ${input.conversationId === undefined ? sql`` : sql`AND conversation_id = ${input.conversationId}`}
            ORDER BY rowid DESC
          `.pipe(Effect.mapError(sqlError));
          const works: SilanWork[] = [];
          for (const { json } of rows) {
            works.push(yield* decodeWorkJson(json).pipe(Effect.mapError(sqlError)));
          }
          return { works };
        }),
        readFile: Effect.fn("SilanContinuity.fixtureReadFile")(function* (authorize, input) {
          const work = yield* lookup(authorize, input);
          if (input.expectedRevision !== work.revision) return yield* stale();
          const delegation = work.delegation;
          if (!delegation || input.attempt !== delegation.attempt || !delegation.result)
            return yield* new SilanWorkError({ reason: "invalidResultState" });
          return yield* readWorkFile(directory, delegation.result.files, input.path);
        }),
        verify: Effect.fn("SilanContinuity.fixtureVerify")(function* (authorize, input) {
          const work = yield* lookup(authorize, input);
          if (input.expectedRevision !== work.revision) return yield* stale();
          const delegation = work.delegation;
          const result = delegation?.result;
          if (!delegation || input.attempt !== delegation.attempt || !result)
            return yield* new SilanWorkError({ reason: "invalidResultState" });
          const criteria = yield* verifyCriteria(
            directory,
            result.files,
            work.acceptance ?? [],
            result.verification?.criteria ?? [],
          );
          const status = criteria.some(({ status }) => status === "fail")
            ? "verificationFailed"
            : criteria.every(({ status }) => status === "pass")
              ? "verified"
              : "executed";
          const next: SilanWork = {
            ...work,
            revision: SilanRevision.make(work.revision + 1),
            delegation: {
              ...delegation,
              result: {
                ...result,
                status,
                verification: { status, criteria, at, experience: result.experience },
              },
            },
          };
          return yield* committed(next, input.commandId, "verifyWork");
        }),
        recordJudgement: Effect.fn("SilanContinuity.fixtureRecordJudgement")(
          function* (authorize, input) {
            const work = yield* lookup(authorize, input);
            if (input.expectedRevision !== work.revision) return yield* stale();
            const delegation = work.delegation;
            const result = delegation?.result;
            if (!delegation || input.attempt !== delegation.attempt || !result)
              return yield* new SilanWorkError({ reason: "invalidResultState" });
            const criterion = (work.acceptance ?? [])[input.criterion];
            if (!criterion || criterion.check)
              return yield* new SilanWorkError({ reason: "invalidResultState" });
            const criteria = yield* verifyCriteria(
              directory,
              result.files,
              work.acceptance ?? [],
              result.verification?.criteria ?? [],
              input,
            );
            const status = criteria.some(({ status }) => status === "fail")
              ? "verificationFailed"
              : criteria.every(({ status }) => status === "pass")
                ? "verified"
                : "executed";
            const next: SilanWork = {
              ...work,
              revision: SilanRevision.make(work.revision + 1),
              delegation: {
                ...delegation,
                result: {
                  ...result,
                  status,
                  verification: { status, criteria, at, experience: result.experience },
                },
              },
            };
            return yield* committed(next, input.commandId, "recordJudgement");
          },
        ),
        start: Effect.fn("SilanContinuity.fixtureStart")(function* (authorize, input) {
          const work = yield* lookup(authorize, input);
          if (input.expectedRevision !== work.revision) return yield* stale();
          if (startable) {
            if (work.status !== "approved" || work.delegation !== undefined)
              return yield* new SilanWorkError({ reason: "invalidResultState" });
            const next = decodeWork({
              ...work,
              delegation: {
                attempt: 1,
                threadId: "fixture-thread",
                sourceRunId: "fixture-run",
                instanceId: input.instanceId,
                model: input.model,
                status: "executed",
                requestedAt: at,
                events: [],
                result: {
                  status: "executed",
                  ...files,
                  finalMessage: "The totals job finished.",
                  checkpoint: null,
                  experience,
                },
              },
            });
            return yield* committed(next, input.commandId, "startWork");
          }
          const delegation = work.delegation;
          if (!delegation) return yield* new SilanWorkError({ reason: "invalidResultState" });
          const { result, ...restDelegation } = delegation;
          if (delegation.attempt >= work.budget)
            return yield* new SilanWorkError({ reason: "budgetExhausted" });
          if (
            result?.status !== "verificationFailed" ||
            input.instanceId !== "codex" ||
            input.model !== "fixture-model"
          )
            return yield* new SilanWorkError({ reason: "invalidResultState" });
          return yield* committed(
            {
              ...work,
              delegation: {
                ...restDelegation,
                status: "running",
                attempt: delegation.attempt + 1,
              },
            },
            input.commandId,
            "startWork",
          );
        }),
      });
      const seederLayer = Layer.succeed(WorkFixtureSeeder, {
        seed: Effect.fn("SilanContinuity.fixtureSeed")(function* (conversation, sourceRunId) {
          if (startable) return;
          const work = buildInitial(
            {
              environmentId: conversation.environmentId,
              ownerScope: conversation.ownerScope,
              principalId: conversation.createdByPrincipalId,
            },
            conversation.id,
          );
          yield* sql`
            INSERT INTO silan_work (
              id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
              expires_at_ms, status, work_json, space_id, mount_id
            ) VALUES (
              ${work.id}, ${work.environmentId}, ${work.ownerScope}, ${work.principalId},
              ${work.conversationId}, ${sourceRunId}, ${Date.parse(work.expiresAt)},
              ${work.status}, ${encodeWorkJson(work)}, ${conversation.spaceId ?? null}, NULL
            )
          `;
          if (detailedTotals) {
            yield* sql`
              INSERT INTO silan_conversations (
                environment_id, conversation_id, owner_scope, created_by_principal_id, title,
                lifecycle, revision, message_count, last_message_at, created_sequence,
                created_at, updated_at, space_id
              ) VALUES (
                ${conversation.environmentId}, ${priorConversationId}, ${conversation.ownerScope},
                ${conversation.createdByPrincipalId}, 'Prepare category totals', 'active', 2, 1,
                ${at}, 1, ${at}, ${at}, ${conversation.spaceId ?? null}
              )
            `;
            yield* sql`
              INSERT INTO silan_conversation_messages (
                environment_id, owner_scope, conversation_id, message_id, author_principal_id,
                kind, ordinal, sequence, content, lifecycle, revision, created_at, updated_at
              ) VALUES (
                ${conversation.environmentId}, ${conversation.ownerScope}, ${priorConversationId},
                ${priorMessageId}, ${conversation.createdByPrincipalId}, 'user', 1, 1,
                ${`Delegate a totals job: ${detailedTotalsGoal}`},
                'active', 1, ${at}, ${at}
              )
            `;
            yield* sql`
              INSERT INTO silan_runs (
                run_id, environment_id, owner_scope, conversation_id, input_message_id,
                session_id, scope_context_epoch, materials_json, material_names_json,
                status, text, created_at
              ) VALUES (
                ${priorRunId}, ${conversation.environmentId}, ${conversation.ownerScope},
                ${priorConversationId}, ${priorMessageId}, 'fixture-prior-totals-session', 1,
                '[]', '[]', 'completed',
                'Delegated the category totals job: read exports/items.csv in the workspace, sum the total column by category for Books and Music, and write totals.csv with columns category,total (Books: 2, Music: 5).',
                ${at}
              )
            `;
          }
        }, Effect.mapError(sqlError)),
      });
      return Layer.merge(delegationLayer, seederLayer);
    }),
  );
