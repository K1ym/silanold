import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { AuthSessionId, CommandId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanMessageId,
  SilanSpaceMountId,
  type SilanConversation,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SilanMutateNotesInput } from "@t3tools/contracts/silan/notes";
import {
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanWorkId, SilanWork } from "@t3tools/contracts/silan/work";
import { SilanOutbox } from "../foundation/SilanOutbox.ts";
import { SilanRunStore } from "../foundation/SilanRunStore.ts";
import { SilanExperiences } from "../memory/SilanExperiences.ts";
import * as SilanModel from "../model/SilanModelDriver.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as Silan from "../layer.ts";
import * as SilanService from "./SilanService.ts";

import {
  appendInput,
  completed,
  createInput,
  dynamicContextText,
  environmentId,
  generatingInput,
  identity,
  makeSilanLayer,
  memoryLayer,
  otherOwner,
  owner,
  registerOwner,
  reply,
  started,
} from "./SilanService.testkit.ts";

const encodeCoordinatorFixture = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const encodeCoordinatorFixtureWork = Schema.encodeSync(Schema.fromJsonString(SilanWork));

function coordinatorFixtureWork(
  conversation: SilanConversation,
  workId: SilanWorkId,
  resource: SilanWork["resource"] = { kind: "sandboxDirectory", directory: "/test/work" },
) {
  return encodeCoordinatorFixtureWork({
    id: workId,
    environmentId: conversation.environmentId,
    ownerScope: conversation.ownerScope,
    principalId: conversation.createdByPrincipalId,
    conversationId: conversation.id,
    title: "Work in progress",
    goal: "Verify the candidate.",
    categories: ["read"],
    budget: 1,
    inputs: [],
    executor: { kind: "t3Provider" },
    resource,
    expiresAt: "2030-01-01T00:00:00.000Z",
    status: "approved",
    revision: SilanRevision.make(1),
  });
}

it.effect(
  "batches coordinator events behind real input and keeps the internal anchor out of evidence",
  () =>
    Effect.gen(function* () {
      const streaming = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const requests: SilanModelRequest[] = [];
      const driver = makeSilanLayer((request) => {
        requests.push(request);
        if (request.messages.at(-1)?.content === "Read my instruction first.") {
          return Stream.fail(new SilanModelError({ reason: "protocolError" }));
        }
        if (requests.length !== 1) return reply("Handled.");
        return Stream.concat(
          Stream.make<SilanModelStreamEvent[]>(started),
          Stream.fromEffect(
            Deferred.succeed(streaming, undefined).pipe(Effect.andThen(Deferred.await(release))),
          ).pipe(
            Stream.flatMap(() =>
              Stream.make<SilanModelStreamEvent[]>(
                { type: "textDelta", text: "First reply." },
                completed,
              ),
            ),
          ),
        );
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const runs = yield* SilanRunStore;
        const experiences = yield* SilanExperiences;
        const sql = yield* SqlClient.SqlClient;
        const outbox = yield* SilanOutbox;
        yield* registerOwner();
        const { conversation, runId } = yield* service.createConversation(owner, {
          commandId: CommandId.make("coordinator-batching-topic"),
          initialMessage: { content: "Start the work.", runRequest: { materials: [] } },
        });
        assert.ok(runId);
        const { environmentId, ownerScope, id: conversationId } = conversation;
        const scope = { environmentId, ownerScope, conversationId };
        const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
        yield* Deferred.await(streaming);

        const ids = ["a", "b", "c"].map((id) => SilanWorkId.make(id.repeat(32)));
        const baseCommit = "a".repeat(40);
        const headCommit = "b".repeat(40);
        const branch = "silan/work/coordinator-ledger";
        yield* sql`
        INSERT INTO silan_work
          (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id, expires_at_ms, status, work_json)
        VALUES
          (${ids[0]!}, ${environmentId}, ${ownerScope}, ${conversation.createdByPrincipalId}, ${conversationId},
           ${runId}, 999999, 'approved', ${coordinatorFixtureWork(conversation, ids[0]!, {
             kind: "projectWorktree",
             projectId: ProjectId.make("project-one"),
             mountId: SilanSpaceMountId.make("mount-one"),
             directory: "/test/work",
             branch,
             baseCommit,
           })})
      `;
        yield* sql`
        INSERT INTO silan_work_delegations
          (work_id, attempt, thread_id, claim_id, directory, status, delegation_json)
        VALUES (${ids[0]!}, 2, 'attempt-two', 'claim-two', '/test/work', 'needsVerification',
          ${encodeCoordinatorFixture({
            result: {
              gitHandoff: { branch, baseCommit, headCommit },
              verification: {
                gateReceipts: [{ headCommit, allPassed: true }],
                evalReceipts: [{ headCommit: baseCommit, allPassed: true }],
                blindReviewReceipts: [{ headCommit, verdict: "approved" }],
              },
              mergeProposed: { headCommit: baseCommit },
            },
          })})
      `;
        const events = ids.map((workId) => ({
          ...scope,
          workId,
          eventKey: workId,
          kind: "work_completed" as const,
          attempt: 1,
          revision: 2,
          baseCommit,
          headCommit,
        }));
        const rolledBack = yield* outbox
          .transaction(
            runs
              .recordCoordinatorEvent({ ...events[0]!, eventKey: "rolled-back" })
              .pipe(Effect.andThen(Effect.fail("transaction-aborted"))),
          )
          .pipe(Effect.flip);
        assert.equal(rolledBack, "transaction-aborted");
        assert.deepEqual(
          yield* Effect.forEach(events, runs.recordCoordinatorEvent, { concurrency: "unbounded" }),
          [true, true, true],
        );
        assert.isFalse(yield* runs.enqueueCoordinatorEvent(events[0]!));
        yield* runtime.notifyCoordinatorEvents(scope);
        assert.isUndefined(yield* runtime.wakeCoordinatorIfIdle(scope));

        yield* service.mutateQueue(owner, {
          commandId: CommandId.make("coordinator-batching-user-priority"),
          conversationId,
          change: {
            action: "enqueue",
            content: "Read my instruction first.",
            runRequest: { materials: [] },
          },
        });
        yield* Deferred.succeed(release, undefined);
        assert.isTrue(yield* Fiber.join(worker));
        yield* runtime.drain("foreground");
        assert.lengthOf(requests, 3);
        assert.equal(requests[1]?.messages.at(-1)?.content, "Read my instruction first.");
        const ledger = dynamicContextText(requests[1]?.messages);
        assert.include(ledger, "workEngineeringLedger");
        assert.match(ledger, /"gateStatus"\s*:\s*"passed"/);
        assert.match(ledger, /"evalStatus"\s*:\s*"stale"/);
        assert.match(ledger, /"blindReviewStatus"\s*:\s*"approved"/);
        assert.match(ledger, /"mergeStatus"\s*:\s*"stale"/);
        const handoff = dynamicContextText(requests[2]?.messages);
        assert.include(handoff, "coordinatorHandoff");
        for (const workId of ids) assert.include(handoff, workId);
        for (const anchor of [branch, baseCommit, headCommit]) assert.include(handoff, anchor);
        assert.equal(requests[2]?.messages.at(-1)?.role, "system");

        const [systemRun, ...others] = yield* sql<{
          readonly runId: NonNullable<typeof runId>;
          readonly messageId: SilanMessageId;
          readonly status: string;
        }>`
        SELECT run_id AS runId, input_message_id AS messageId, status
        FROM silan_runs WHERE origin = 'coordinator_continuation'
      `;
        assert.lengthOf(others, 0);
        assert.ok(systemRun);
        assert.equal(systemRun.status, "completed");
        assert.equal(
          yield* experiences
            .captureMessage(scope, systemRun.messageId, conversation.createdAt)
            .pipe(
              Effect.flip,
              Effect.map(({ _tag }) => _tag),
            ),
          "SilanExperienceSourceNotFoundError",
        );
        const page = yield* service.getConversation(owner, { conversationId, includeRuns: true });
        assert.deepEqual(
          page.messages.map(({ content }) => content),
          ["Read my instruction first.", "Start the work."],
        );
        assert.include(
          page.runs?.find(({ id }) => id === systemRun.runId),
          {
            origin: "coordinator_continuation",
            contextOrdinal: 3,
            text: "Handled.",
          },
        );
        const consumed = yield* sql<{ readonly runId: string; readonly count: number }>`
        SELECT claimed_by_run_id AS runId, count(*) AS count FROM silan_coordinator_events
        WHERE consumed_at IS NOT NULL GROUP BY claimed_by_run_id
      `;
        assert.deepEqual(consumed, [{ runId: systemRun.runId, count: 3 }]);

        yield* runtime.drain("title");
        assert.lengthOf(requests, 4);
        assert.notInclude(dynamicContextText(requests[3]?.messages), "coordinatorHandoff");
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "recovers a credential result from an older run and closes only orphaned attempt requests",
  () =>
    Effect.gen(function* () {
      const requests: SilanModelRequest[] = [];
      const driver = makeSilanLayer((request) => {
        requests.push(request);
        return reply("Handled.");
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const original = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Original user turn", runRequest: { materials: [] } },
        });
        assert.ok(original.runId);
        yield* runtime.drain("foreground");
        const {
          environmentId,
          ownerScope,
          id: conversationId,
          createdByPrincipalId,
        } = original.conversation;
        const next = yield* service.appendUserMessage(owner, {
          ...appendInput,
          commandId: CommandId.make("credential-result-older-run"),
          conversationId,
          content: "Newer user turn",
          expectedRevision: original.conversation.revision,
          runRequest: { materials: [] },
        });
        assert.ok(next.runId);
        yield* runtime.drain("foreground");
        const now = DateTime.formatIso(yield* DateTime.now);
        const workId = SilanWorkId.make("a".repeat(32));
        yield* sql`
        INSERT INTO silan_work
          (id, environment_id, owner_scope, principal_id, conversation_id, source_run_id, expires_at_ms, status, work_json)
        VALUES (${workId}, ${environmentId}, ${ownerScope}, ${createdByPrincipalId}, ${conversationId},
          ${original.runId}, 9999999, 'approved', ${coordinatorFixtureWork(original.conversation, workId)})
      `;
        yield* sql`
        INSERT INTO silan_work_delegations
          (work_id, attempt, thread_id, claim_id, directory, status, delegation_json)
        VALUES (${workId}, 1, 'old-attempt', 'old-claim', '/test/old', 'needsVerification', '{"runId":"old-run"}'),
          (${workId}, 2, 'live-attempt', 'live-claim', '/test/live', 'running', '{"runId":"live-run"}')
      `;
        yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('live-run', 'live-attempt', 1, 'test', 'waiting', ${now}, '{}')
      `;
        yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
        VALUES ('live-item', 'live-attempt', 'live-run', 1, 'secret_request', 'waiting', ${now}, '{"secretStatus":"pending"}'),
          ('old-item-in-live-thread', 'live-attempt', 'older-run', 2, 'secret_request', 'waiting', ${now}, '{"secretStatus":"pending"}')
      `;
        yield* sql`
        INSERT INTO silan_credential_requests (request_id, environment_id, owner_scope, conversation_id, run_id,
          status, label, reason, auto_continue, origin_kind, origin_thread_id, origin_turn_item_id,
          origin_work_id, created_at, resolved_at)
        VALUES
          ('orphan', ${environmentId}, ${ownerScope}, ${conversationId}, ${original.runId},
            'pending', 'Old', 'Old attempt', 0, 'botThread', 'old-attempt', 'old-item', ${workId}, ${now}, NULL),
          ('live', ${environmentId}, ${ownerScope}, ${conversationId}, ${original.runId},
            'pending', 'Live', 'Live attempt', 0, 'botThread', 'live-attempt', 'live-item', ${workId}, ${now}, NULL),
          ('stale-run', ${environmentId}, ${ownerScope}, ${conversationId}, ${original.runId},
            'pending', 'Stale', 'Different run', 0, 'botThread', 'live-attempt', 'old-item-in-live-thread', ${workId}, ${now}, NULL),
          ('answered', ${environmentId}, ${ownerScope}, ${conversationId}, ${original.runId},
            'cancelled', 'Declined', 'Prior turn', 1, 'silan', NULL, NULL, NULL, ${now}, ${now})
      `;
        yield* runtime.recover;
        yield* runtime.recover;
        yield* runtime.drain("foreground");
        assert.deepEqual(
          yield* sql`SELECT request_id, status, auto_continue FROM silan_credential_requests ORDER BY request_id`,
          [
            { request_id: "answered", status: "cancelled", auto_continue: 0 },
            { request_id: "live", status: "pending", auto_continue: 0 },
            { request_id: "orphan", status: "expired", auto_continue: 0 },
            { request_id: "stale-run", status: "expired", auto_continue: 0 },
          ],
        );
        assert.lengthOf(requests, 3);
        assert.include(dynamicContextText(requests[2]?.messages), '"requestId":"answered"');
        assert.include(dynamicContextText(requests[2]?.messages), '"status":"declined"');
        assert.notInclude(dynamicContextText(requests[2]?.messages), '"requestId":"orphan"');
        assert.isFalse(yield* runtime.executeOne("foreground"));
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect(
  "releases an unconsumed coordinator batch after queued user preemption and startup recovery",
  () =>
    Effect.gen(function* () {
      let systemRequests = 0;
      const driver = makeSilanLayer((request) => {
        if (!dynamicContextText(request.messages).includes("coordinatorHandoff"))
          return reply("User reply.");
        systemRequests += 1;
        return reply("Recovered the handoff.");
      });
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const runs = yield* SilanRunStore;
        const sql = yield* SqlClient.SqlClient;
        const { conversation } = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Start.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        const { environmentId, ownerScope, id: conversationId } = conversation;
        const scope = { environmentId, ownerScope, conversationId };
        yield* runs.recordCoordinatorEvent({
          ...scope,
          eventKey: "held-until-recovery",
          workId: SilanWorkId.make("d".repeat(32)),
          kind: "work_failed",
          attempt: 1,
        });
        const staged = yield* runtime.wakeCoordinatorIfIdle(scope);
        assert.ok(staged);
        yield* service.mutateQueue(owner, {
          commandId: CommandId.make("preempt-staged-coordinator"),
          conversationId,
          change: { action: "enqueue", content: "Handle me first.", runRequest: { materials: [] } },
        });
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.equal((yield* runs.get(staged))?.status, "interrupted");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.equal(systemRequests, 0);

        const startedRun = yield* runtime.wakeCoordinatorIfIdle(scope);
        assert.ok(startedRun);
        const outbox = yield* SilanOutbox;
        yield* outbox.transaction(
          Effect.gen(function* () {
            const job = yield* outbox.claim("foreground");
            assert.ok(job);
            assert.equal(job.runId, startedRun);
            assert.isTrue(yield* runs.start(job.runId, job.lease));
          }),
        );
        yield* runtime.recover;
        yield* runtime.drain("foreground");
        assert.equal(systemRequests, 1);
        const [consumed] = yield* sql<{ readonly runId: NonNullable<typeof staged> }>`
        SELECT claimed_by_run_id AS runId FROM silan_coordinator_events
        WHERE event_key = 'held-until-recovery' AND consumed_at IS NOT NULL
      `;
        assert.ok(consumed);
        assert.notEqual(consumed.runId, staged);
        assert.notEqual(consumed.runId, startedRun);
        assert.equal((yield* runs.get(consumed.runId))?.text, "Recovered the handoff.");
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);

it.effect("commits one generating receipt and rolls back an enqueue failure", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const sql = yield* SqlClient.SqlClient;
    const sessions = yield* AuthSessions.AuthSessionRepository;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    yield* sql`
      CREATE TEMP TRIGGER reject_silan_job BEFORE INSERT ON silan_outbox
      BEGIN SELECT RAISE(ABORT, 'test enqueue failure'); END
    `;
    assert.isTrue(
      Exit.isFailure(yield* Effect.exit(service.appendUserMessage(owner, generatingInput))),
    );
    const read = () =>
      service.getConversation(owner, {
        conversationId: createInput.conversationId,
        includeRuns: true,
      });
    const before = yield* read();
    assert.equal(before.conversation.revision, 1);
    assert.equal(before.messages.length, 1);
    assert.deepEqual(before.runs, []);
    assert.equal(before.runSequence, 0);
    assert.isFalse(yield* runtime.executeOne("foreground"));
    yield* sql`DROP TRIGGER reject_silan_job`;

    const [first, retry] = yield* Effect.all(
      [
        service.appendUserMessage(owner, generatingInput),
        service.appendUserMessage(owner, generatingInput),
      ],
      { concurrency: 2 },
    );
    assert.ok(first.runId);
    assert.deepEqual(first, retry);
    const after = yield* read();
    assert.equal(after.messages.length, 2);
    assert.equal(after.runSequence, 1);
    assert.deepEqual(
      after.runs?.map(({ id, status }) => [id, status]),
      [[first.runId, "queued"]],
    );

    const queued = yield* service.appendUserMessage(owner, {
      ...generatingInput,
      commandId: CommandId.make("queue before claim"),
      expectedRevision: after.conversation.revision,
    });
    assert.ok(queued.runId);
    for (const changed of [
      appendInput,
      { ...generatingInput, runRequest: { materials: [{ name: "plan.md", text: "Changed" }] } },
    ]) {
      assert.equal(
        (yield* service.appendUserMessage(owner, changed).pipe(Effect.flip))._tag,
        "SilanCommandConflictError",
      );
    }
    assert.isTrue(yield* runtime.executeOne("foreground"));
    assert.isTrue(yield* runtime.executeOne("foreground"));
    assert.isFalse(yield* runtime.executeOne("foreground"));
    yield* sessions.revoke({ sessionId: owner.sessionId, revokedAt: yield* DateTime.now });
    assert.equal(
      (yield* service.appendUserMessage(owner, generatingInput).pipe(Effect.flip))._tag,
      "SilanAccessDeniedError",
    );
  }).pipe(
    Effect.provide(
      makeSilanLayer(() => reply("Acknowledged.")).pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);

it.effect.each([
  "tool round",
  "final streaming",
  "failure",
  "steer then stop",
  "stop then steer",
] as const)("delivers steering across %s", (timing) =>
  Effect.gen(function* () {
    const receiving = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const requests: SilanModelRequest[] = [];
    const toolCall = {
      type: "toolCallCompleted",
      toolCallId: "inspect",
      toolName: "listAgenda",
      index: 0,
      arguments: {},
    } satisfies SilanModelStreamEvent;
    const driver = makeSilanLayer((request) => {
      requests.push(request);
      if (requests.length === 1) {
        return Stream.concat(
          Stream.make<SilanModelStreamEvent[]>(started, { type: "textDelta", text: "First " }),
          Stream.fromEffect(
            Deferred.succeed(receiving, undefined).pipe(Effect.andThen(Deferred.await(resume))),
          ).pipe(
            Stream.flatMap(() =>
              timing === "failure"
                ? Stream.fail(new SilanModelError({ reason: "protocolError" }))
                : timing === "final streaming"
                  ? Stream.make(completed)
                  : Stream.make<SilanModelStreamEvent[]>(toolCall, {
                      type: "completed",
                      finishReason: "tool_calls",
                    }),
            ),
          ),
        );
      }
      if (timing === "tool round" && requests.length === 2) {
        return Stream.make<SilanModelStreamEvent[]>(
          started,
          { ...toolCall, toolCallId: "inspect-again" },
          { type: "completed", finishReason: "tool_calls" },
        );
      }
      return reply("Done");
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const original = yield* service.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Start here", runRequest: { materials: [] } },
      });
      assert.ok(original.runId);
      const conversationId = original.conversation.id;
      const read = () => service.getConversation(owner, { conversationId, includeRuns: true });
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(receiving);
      const stopInput = {
        commandId: CommandId.make("steering-stop"),
        conversationId,
        runId: original.runId,
      };
      const stop = service.stopRun(owner, stopInput);
      if (timing === "stop then steer") yield* stop;

      const input = {
        conversationId,
        expectedRevision: original.conversation.revision,
        commandId: CommandId.make("steering-first"),
        content: "Change the direction",
        runRequest: { materials: [{ name: "constraint.md", text: "Stay within the budget." }] },
      };
      const sent = yield* service.appendUserMessage(otherOwner, input);
      assert.deepEqual(yield* service.appendUserMessage(otherOwner, input), sent);
      assert.ok(sent.runId);
      const before = yield* read();
      assert.equal(sent.message.steering, timing === "stop then steer" ? undefined : true);
      assert.deepEqual(
        before.messages.toReversed().map(({ content }) => content),
        ["Start here", input.content],
      );
      expect(before.runs?.find(({ id }) => id === sent.runId)).toMatchObject(
        timing === "stop then steer"
          ? { status: "queued" }
          : { status: "queued", steering: "pending" },
      );
      const scope = { ...original.conversation, conversationId };
      const runs = yield* SilanRunStore;
      const events = yield* runs.replay(scope, 0);
      assert.deepEqual(
        events.map(({ sequence }) => sequence),
        [1, 2, 3, 4, ...(timing === "stop then steer" ? [5] : [])],
      );
      assert.include(events[2], { type: "textDelta", text: "First " });

      const second =
        timing === "tool round"
          ? yield* service.appendUserMessage(owner, {
              ...input,
              commandId: CommandId.make("steering-second"),
              expectedRevision: sent.conversation.revision,
              content: "Keep this constraint",
              runRequest: { materials: [] },
            })
          : undefined;
      if (timing === "steer then stop") yield* stop;
      if (timing.endsWith("stop") || timing.startsWith("stop")) {
        assert.equal((yield* stop).run.status, "interrupted");
        assert.isFalse(yield* runtime.executeOne("foreground"));
      }
      yield* Deferred.succeed(resume, undefined);
      assert.isTrue(yield* Fiber.join(worker));
      yield* runtime.drain("foreground");

      const after = yield* read();
      const steering = after.runs?.find(({ id }) => id === sent.runId);
      assert.equal(steering?.status, "completed");
      if (timing === "tool round") {
        assert.ok(second);
        expect(steering).toMatchObject({ steering: "consumed", text: "" });
        expect(after.runs?.find(({ id }) => id === second.runId)).toMatchObject({
          steering: "consumed",
          text: "",
        });
        assert.lengthOf(requests, 3);
        assert.deepEqual(
          requests[1]?.messages
            .slice(-3)
            .map(({ role, content }) => (role === "tool" ? role : content)),
          ["tool", input.content, second.message.content],
        );
        assert.deepEqual(
          requests[2]?.messages.filter(({ role }) => role === "user").map(({ content }) => content),
          ["Start here", input.content, second.message.content],
        );
        assert.include(dynamicContextText(requests[1]?.messages), "constraint.md");
        assert.include(
          dynamicContextText(requests[1]?.messages),
          `"current":"${second.message.id}"`,
        );
        const next = yield* service.appendUserMessage(owner, {
          ...input,
          commandId: CommandId.make("after steering"),
          expectedRevision: after.conversation.revision,
          content: "New turn",
        });
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(next.runId);
        assert.deepEqual(requests[3]?.messages.filter(({ role }) => role !== "system").slice(-5), [
          { role: "user", content: "Start here" },
          { role: "user", content: input.content },
          { role: "user", content: second.message.content },
          { role: "assistant", content: "First Done" },
          { role: "user", content: "New turn" },
        ]);
      } else {
        expect(steering).toMatchObject({ text: "Done" });
        assert.isUndefined(steering?.steering);
        assert.lengthOf(requests, 2);
        assert.deepEqual(requests[1]?.messages.at(-1), { role: "user", content: input.content });
        assert.equal(
          after.runs?.find(({ id }) => id === original.runId)?.status,
          timing === "final streaming"
            ? "completed"
            : timing === "failure"
              ? "failed"
              : "interrupted",
        );
      }
      assert.deepEqual(yield* service.appendUserMessage(otherOwner, input), sent);
      assert.isFalse(yield* runtime.executeOne("foreground"));
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("runs another conversation while the oldest conversation is still streaming", () =>
  Effect.gen(function* () {
    const streaming = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const starts: string[] = [];
    const driver = makeSilanLayer((request) => {
      const input = request.messages.at(-1)?.content ?? "";
      starts.push(input);
      return input === "Hold the first conversation"
        ? Stream.concat(
            Stream.fromIterable<SilanModelStreamEvent>([started, { type: "textDelta", text: "A" }]),
            Stream.fromEffect(
              Deferred.succeed(streaming, undefined).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.as(completed),
              ),
            ),
          )
        : reply(input);
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      const first = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        content: "Hold the first conversation",
      });
      assert.ok(first.runId);
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("other conversation"),
        initialMessage: { content: "Answer independently", runRequest: { materials: [] } },
      });
      assert.ok(second.runId);

      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(streaming);
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.deepEqual(starts, ["Hold the first conversation", "Answer independently"]);
      assert.equal((yield* runs.get(first.runId))?.status, "running");
      assert.equal((yield* runs.get(second.runId))?.status, "completed");
      yield* service.stopRun(owner, {
        commandId: CommandId.make("stop first conversation"),
        conversationId: first.conversation.id,
        runId: first.runId,
      });
      const queued = yield* service.appendUserMessage(owner, {
        ...generatingInput,
        commandId: CommandId.make("another run in first conversation"),
        expectedRevision: first.conversation.revision,
        content: "Wait for the old stream to exit",
      });
      assert.ok(queued.runId);
      assert.isFalse(yield* runtime.executeOne("foreground"));
      assert.equal((yield* runs.get(queued.runId))?.status, "queued");

      yield* Deferred.succeed(finish, undefined);
      assert.isTrue(yield* Fiber.join(worker));
      yield* runtime.drain("foreground");
      assert.deepEqual(starts, [
        "Hold the first conversation",
        "Answer independently",
        "Wait for the old stream to exit",
      ]);
      assert.equal((yield* runs.get(queued.runId))?.status, "completed");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("keeps the running model for tool rounds and resolves queued work when claimed", () =>
  Effect.gen(function* () {
    const streaming = yield* Deferred.make<void>();
    const firstBody = Promise.withResolvers<ReadableStreamDefaultController<string>>();
    const requests: Array<{ url: string; model: string; key: string | null }> = [];
    const cipher = {
      type: "reasoning",
      id: "rs-attempt",
      summary: [],
      encrypted_content: "fixture-cipher",
    };
    const responsesInputs: unknown[] = [];
    const instanceId = ProviderInstanceId.make("silan-binding-fixture");
    const oldEndpoint = { baseUrl: "https://old.fixture/v1", model: "old", apiKey: "old-key" };
    const newEndpoint = { baseUrl: "https://new.fixture/v1", model: "new", apiKey: "new-key" };
    const config = ({ baseUrl, apiKey }: typeof oldEndpoint) =>
      ({ kind: "openaiCompatible", enabled: true, baseUrl, apiKey }) as const;
    const settingsLayer = ServerSettings.layerTest({
      textGenerationModelSelection: { instanceId, model: oldEndpoint.model },
      textGenerators: { [instanceId]: config(oldEndpoint) },
    });
    const frame = (delta: object, finish_reason: string | null = null) =>
      "data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
    const upstream: typeof fetch = async (url, init) => {
      const payload = JSON.parse(String(init?.body));
      const { model } = payload;
      requests.push({
        url: String(url),
        model,
        key: new Headers(init?.headers).get("authorization"),
      });
      if (String(url).endsWith("/responses")) {
        assert.equal(payload.max_output_tokens, 4096);
        responsesInputs.push(payload.input);
        const event = (type: string, properties: object) =>
          "data: " + JSON.stringify({ type, ...properties }) + "\n\n";
        const output =
          responsesInputs.length === 1
            ? [
                cipher,
                {
                  type: "function_call",
                  id: "fn-attempt",
                  call_id: "call-attempt",
                  name: "inspectMaterial",
                  arguments: "{}",
                },
              ]
            : [];
        return new Response(
          (output.length > 0 ? "" : event("response.output_text.delta", { delta: model })) +
            event("response.completed", { response: { output } }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const body = new ReadableStream<string>({
        start(controller) {
          if (requests.length === 1) {
            controller.enqueue(frame({ content: "Before the tool. " }));
            firstBody.resolve(controller);
            return;
          }
          controller.enqueue(frame({ content: model }, "stop"));
          controller.close();
        },
      });
      return new Response(body.pipeThrough(new TextEncoderStream()), {
        headers: { "content-type": "text/event-stream" },
      });
    };
    const live = Silan.layerServices.pipe(
      Layer.provide(SilanModel.layer),
      Layer.provideMerge(settingsLayer),
      Layer.provide([
        identity,
        NodeCrypto.layer,
        NodeServices.layer,
        SqlitePersistence.layerMemory,
      ]),
    );
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      const first = yield* service.appendUserMessage(owner, generatingInput);
      const second = yield* service.createConversation(owner, {
        commandId: CommandId.make("queue before settings change"),
        initialMessage: { content: "Queued", runRequest: { materials: [] } },
      });
      assert.ok(first.runId);
      assert.ok(second.runId);
      const firstRun = first.runId;
      const observer = yield* service
        .subscribeRuns(owner, {
          conversationId: first.conversation.id,
          afterSequence: 0,
        })
        .pipe(
          Stream.filter((event) => event.type === "textDelta"),
          Stream.take(1),
          Stream.runForEach(() => Deferred.succeed(streaming, undefined)),
          Effect.forkScoped,
        );
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(streaming);
      yield* Fiber.join(observer);
      assert.equal((yield* runs.get(second.runId))?.status, "queued");

      yield* settings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "provider-only",
        },
        silanModel: {
          ...newEndpoint,
          protocol: "responses",
          contextWindowTokens: 32_768,
          maxOutputTokens: 4_096,
        },
      });
      const body = yield* Effect.promise(() => firstBody.promise);
      body.enqueue(
        frame(
          {
            tool_calls: [
              {
                index: 0,
                id: "call-inspect",
                function: { name: "inspectMaterial", arguments: "{}" },
              },
            ],
          },
          "tool_calls",
        ),
      );
      body.close();
      assert.isTrue(yield* Fiber.join(worker));
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.include(yield* runs.get(firstRun), { status: "completed", failure: null });
      assert.include(yield* runs.get(second.runId), { status: "completed", failure: null });
      const followup = yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("next responses turn"),
        conversationId: second.conversation.id,
        expectedRevision: second.conversation.revision,
        content: "Next turn",
        runRequest: { materials: [] },
      });
      assert.ok(followup.runId);
      assert.isTrue(yield* runtime.executeOne("foreground"));
      assert.include(yield* runs.get(followup.runId), { status: "completed", failure: null });
      assert.deepEqual(
        requests,
        [oldEndpoint, oldEndpoint, newEndpoint, newEndpoint, newEndpoint].map(
          ({ baseUrl, model, apiKey }, index) => ({
            url: baseUrl + (index < 2 ? "/chat/completions" : "/responses"),
            model,
            key: "Bearer " + apiKey,
          }),
        ),
      );
      assert.notInclude(JSON.stringify(responsesInputs[0]), cipher.encrypted_content);
      assert.include(JSON.stringify(responsesInputs[1]), cipher.encrypted_content);
      assert.notInclude(JSON.stringify(responsesInputs[2]), cipher.encrypted_content);
    }).pipe(Effect.provide(live), Effect.provideService(FetchHttpClient.Fetch, upstream));
  }),
);

it.effect("dispatches four foreground conversations and claims the next on completion", () =>
  Effect.gen(function* () {
    const release = yield* Effect.forEach(["A", "B", "C", "D"], () => Deferred.make<void>());
    const startedInputs: string[] = [];
    const driver = makeSilanLayer((request) => {
      const input = request.messages.at(-1)?.content ?? "";
      startedInputs.push(input);
      const hold = release["ABCD".indexOf(input)];
      return hold
        ? Stream.fromEffect(Deferred.await(hold)).pipe(Stream.flatMap(() => reply(input)))
        : reply(input);
    });
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;
      yield* registerOwner();
      const jobs = yield* Effect.forEach(["A", "B", "C", "D", "E"], (input) =>
        service.createConversation(owner, {
          commandId: CommandId.make(`queue conversation ${input}`),
          initialMessage: { content: input, runRequest: { materials: [] } },
        }),
      );
      yield* runtime.work("foreground").pipe(Effect.forkScoped);
      yield* TestClock.adjust("1 millis");
      assert.sameMembers(startedInputs, ["A", "B", "C", "D"]);
      const [first, , , , last] = jobs;
      assert.ok(first?.runId);
      assert.ok(last?.runId);
      assert.equal((yield* runs.get(last.runId))?.status, "queued");

      yield* Deferred.succeed(release[1]!, undefined);
      const settled = yield* service
        .subscribeRuns(owner, {
          conversationId: last.conversation.id,
          afterSequence: 0,
        })
        .pipe(
          Stream.filter((event) => event.type === "runUpdated" && event.run.status === "completed"),
          Stream.runHead,
        );
      assert.equal(settled._tag, "Some");
      assert.equal((yield* runs.get(first.runId))?.status, "running");
      assert.equal((yield* runs.get(last.runId))?.text, "E");
    }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  }),
);

it.effect("batches live text writes and resumes across a flush without repeating deltas", () =>
  Effect.gen(function* () {
    const reachedTail = yield* Deferred.make<void>();
    const sendTail = yield* Deferred.make<void>();
    const tailPublished = yield* Deferred.make<void>();
    const sendLarge = yield* Deferred.make<void>();
    const largePublished = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const tail = " live";
    const large = "🌿".repeat(1_024);
    const deltas = Array.from({ length: 100 }, (_, index) => String(index % 10));
    const driver = makeSilanLayer(() =>
      Stream.concat(
        Stream.fromIterable<SilanModelStreamEvent>([
          started,
          ...deltas.map((text) => ({ type: "textDelta" as const, text })),
        ]),
        Stream.fromEffect(
          Deferred.succeed(reachedTail, undefined).pipe(
            Effect.andThen(Deferred.await(sendTail)),
            Effect.as({ type: "textDelta", text: tail } as const),
          ),
        ),
      ).pipe(
        Stream.concat(
          Stream.fromEffect(
            Deferred.succeed(tailPublished, undefined).pipe(
              Effect.andThen(Deferred.await(sendLarge)),
              Effect.as({ type: "textDelta", text: large } as const),
            ),
          ),
        ),
        Stream.concat(
          Stream.fromEffect(
            Deferred.succeed(largePublished, undefined).pipe(
              Effect.andThen(Deferred.await(finish)),
              Effect.as(completed),
            ),
          ),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const sql = yield* SqlClient.SqlClient;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      yield* service.createConversation(owner, createInput);
      yield* service.appendUserMessage(owner, generatingInput);
      const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
      yield* Deferred.await(reachedTail);

      const conversationId = createInput.conversationId;
      const textWrites = sql<{ count: number }>`
        SELECT count(*) AS count FROM silan_run_events WHERE json_extract(event_json, '$.type') = 'textDelta'
      `;
      assert.equal((yield* textWrites)[0]?.count, 0);
      const textFrom = (afterSequence: number, end: number) =>
        service.subscribeRuns(otherOwner, { conversationId, afterSequence }).pipe(
          Stream.filter((event) => event.type === "textDelta"),
          Stream.takeUntil(({ sequence }) => sequence >= end),
          Stream.runCollect,
        );
      const live = yield* textFrom(2, 102);
      assert.equal(live.map(({ text }) => text).join(""), deltas.join(""));
      assert.deepEqual(
        live.map(({ sequence }) => sequence),
        deltas.map((_, index) => index + 3),
      );
      yield* TestClock.adjust("75 millis");
      assert.equal((yield* textWrites)[0]?.count, 1);
      yield* Deferred.succeed(sendTail, undefined);
      yield* Deferred.await(tailPublished);
      assert.equal((yield* textWrites)[0]?.count, 1);
      const resumed = yield* textFrom(52, 103);
      assert.equal(resumed.map(({ text }) => text).join(""), deltas.slice(50).join("") + tail);
      const page = yield* service.getConversation(otherOwner, {
        conversationId,
        includeRuns: true,
      });
      assert.equal(page.runs?.[0]?.text, deltas.join("") + tail);
      assert.equal(page.runSequence, 103);

      yield* Deferred.succeed(sendLarge, undefined);
      yield* Deferred.await(largePublished);
      assert.equal((yield* textWrites)[0]?.count, 2);
      yield* Deferred.succeed(finish, undefined);
      assert.isTrue(yield* Fiber.join(worker));
      assert.equal((yield* textWrites)[0]?.count, 2);
    }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
  }),
);

it.effect("pushes run activity incrementally instead of the full summary", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    const runs = yield* SilanRunStore;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    const appended = yield* service.appendUserMessage(owner, {
      ...appendInput,
      runRequest: { materials: [] },
    });
    const runId = appended.runId;
    assert.ok(runId);
    const tools = ["findNotes", "readNote", "updatePlan"];
    assert.isTrue(yield* runs.start(runId, "lease"));
    for (const tool of tools) {
      assert.isTrue(yield* runs.recordActivity(runId, "lease", { kind: "tool", tool }));
    }
    assert.isTrue(yield* runs.settle(runId, "lease", "completed", null));

    const events = yield* service
      .subscribeRuns(owner, { conversationId: createInput.conversationId, afterSequence: 0 })
      .pipe(
        Stream.takeUntil(
          (event) => event.type === "runUpdated" && event.run.status === "completed",
        ),
        Stream.runCollect,
      );
    const appends = events.flatMap((event) => (event.type === "activityAppended" ? [event] : []));
    assert.deepEqual(
      appends.map((event) => event.index),
      tools.map((_, index) => index),
    );
    assert.deepEqual(
      appends.map((event) => event.activity),
      tools.map((tool) => ({ kind: "tool" as const, tool })),
    );
    assert.isTrue(appends.every((event) => event.runId === runId));

    // Nothing but the terminal runUpdated may carry activity entries, and the
    // in-flight pushes moved exactly N entries — not one full summary per append.
    const updates = events.flatMap((event) => (event.type === "runUpdated" ? [event.run] : []));
    assert.deepEqual(
      updates.map(({ status }) => status),
      ["queued", "running", "completed"],
    );
    const transferred = events
      .filter((event) => !(event.type === "runUpdated" && event.run.status === "completed"))
      .reduce(
        (count, event) =>
          count +
          (event.type === "activityAppended"
            ? 1
            : event.type === "runUpdated"
              ? (event.run.activity?.length ?? 0)
              : 0),
        0,
      );
    assert.equal(transferred, tools.length);
    const terminal = updates.at(-1);
    assert.deepEqual(
      terminal?.activity,
      tools.map((tool) => ({ kind: "tool" as const, tool })),
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect("publishes committed Notes revisions to authorized owner devices", () =>
  Effect.gen(function* () {
    const service = yield* SilanService.SilanService;
    yield* registerOwner();
    yield* registerOwner(otherOwner);
    const sessions = yield* AuthSessions.AuthSessionRepository;
    const revoked = { ...otherOwner, sessionId: AuthSessionId.make("revoked-notes-reader") };
    yield* registerOwner(revoked);
    const ready = yield* Deferred.make<void>();
    const revokedReady = yield* Deferred.make<void>();
    const events = (caller: AuthenticatedSession, opened: Deferred.Deferred<void>, count: number) =>
      service.subscribe(caller, { includeNotes: true }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(opened, undefined) : Effect.void,
        ),
        Stream.take(count),
        Stream.runCollect,
      );
    const watcher = yield* events(otherOwner, ready, 3).pipe(Effect.forkScoped);
    const blocked = yield* events(revoked, revokedReady, 2).pipe(Effect.flip, Effect.forkScoped);
    yield* Deferred.await(ready);
    yield* Deferred.await(revokedReady);
    yield* sessions.revoke({ sessionId: revoked.sessionId, revokedAt: yield* DateTime.now });

    const input: SilanMutateNotesInput = {
      commandId: CommandId.make("create watched note"),
      mutations: [
        {
          action: "create" as const,
          objectId: SilanWorkObjectId.make("watched"),
          title: "Private content",
        },
      ],
    };
    const result = yield* service.mutateNotes(owner, input);
    yield* service.mutateNotes(owner, input);
    yield* service.createConversation(owner, createInput);
    const [, change, following] = yield* Fiber.join(watcher);
    assert.deepEqual(change, {
      type: "notesChanged",
      environmentId,
      ownerScope: result.receipt.targetScope,
      sequence: 1,
      changes: result.changes,
    });
    assert.include(following, { type: "conversationCreated", sequence: 2 });
    assert.equal((yield* Fiber.join(blocked))._tag, "SilanAccessDeniedError");
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "persists a partial delta through a panel retraction and refreshes the next inspection round",
  () =>
    Effect.gen(function* () {
      const continueStream = yield* Deferred.make<void>();
      let rounds = 0;
      let foreignMaterialId = "";
      const call = (
        toolCallId: string,
        toolName: string,
        args: Record<string, string | number>,
        index: number,
      ) => ({
        type: "toolCallCompleted" as const,
        index,
        toolCallId,
        toolName,
        arguments: args,
      });
      const driver = makeSilanLayer((request) =>
        Stream.suspend(() => {
          rounds += 1;
          const dynamic = dynamicContextText(request.messages);
          const materialId = /"materialId":"([^"]+)"/u.exec(dynamic)?.[1] ?? "";
          assert.notEqual(materialId, "");
          const inspect = [
            call("inspect", "inspectMaterial", { materialId, offset: 0, limit: 8 }, 0),
            call("unknown", "unknown", {}, 1),
            call("invalid", "inspectMaterial", { materialId, offset: -1 }, 2),
            call("other", "inspectMaterial", { materialId: foreignMaterialId }, 3),
            { type: "completed", finishReason: "tool_calls" } as const,
          ];
          if (rounds === 1) {
            assert.include(dynamic, "Prefer the aisle");
            return Stream.concat(
              Stream.fromIterable<SilanModelStreamEvent>([
                started,
                { type: "textDelta", text: "I’ll check. " },
              ]),
              Stream.fromEffect(Deferred.await(continueStream)).pipe(
                Stream.flatMap(() =>
                  Stream.fromIterable<SilanModelStreamEvent>([
                    call("stale-inspection", "inspectMaterial", { materialId, limit: 8 }, 0),
                    { type: "completed", finishReason: "tool_calls" },
                  ]),
                ),
              ),
            );
          }
          const results = request.messages.flatMap((message) =>
            message.role === "tool" ? [[message.toolCallId, message.content]] : [],
          );
          if (rounds === 2) {
            assert.notInclude(dynamic, "Prefer the aisle");
            assert.isEmpty(results);
            assert.deepEqual(request.messages.at(-1), {
              role: "assistant",
              content: "I’ll check. ",
            });
            return Stream.fromIterable<SilanModelStreamEvent>([started, ...inspect]);
          }
          assert.include(results[0]?.[1], '"text":"Mira "');
          assert.deepEqual(results.slice(1, 4), [
            ["unknown", '{"error":"unknownTool"}'],
            ["invalid", '{"error":"invalidArguments"}'],
            ["other", '{"error":"materialNotFound"}'],
          ]);
          if (rounds === 3) {
            return Stream.fromIterable<SilanModelStreamEvent>([
              started,
              call("next", "inspectMaterial", { materialId, offset: 5, limit: 32 }, 0),
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          assert.include(results[4]?.[1], "🎉 chairs the meeting.");
          return reply("Mira chairs the meeting.");
        }),
      );
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* registerOwner();
        const source = yield* service.createConversation(owner, createInput);
        assert.ok(source.message);
        const recorded = yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make("record while streaming"),
          change: {
            action: "record",
            scope: { kind: "global" },
            kind: "preference",
            body: "Prefer the aisle",
          },
        });
        assert.ok(recorded.entry);
        yield* service.appendUserMessage(owner, {
          ...generatingInput,
          content: "Can you check the aisle plan?",
        });
        const runStore = yield* SilanRunStore;
        const different = yield* service.createConversation(owner, {
          commandId: CommandId.make("unrelated"),
          initialMessage: {
            content: "Unrelated",
            runRequest: {
              materials: [{ name: "private.md", text: "Another conversation's file." }],
            },
          },
        });
        assert.ok(different.runId);
        foreignMaterialId = (yield* runStore.materials(different.runId))[0]?.materialId ?? "";
        assert.notEqual(foreignMaterialId, "");
        yield* registerOwner(otherOwner);
        const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
        const events = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: createInput.conversationId,
            afterSequence: 0,
          })
          .pipe(Stream.take(4), Stream.runCollect);
        assert.equal(events[0]?.type, "snapshot");
        assert.deepEqual(
          events.slice(1).map(({ type, sequence }) => [type, sequence]),
          [
            ["runUpdated", 1],
            ["runUpdated", 2],
            ["textDelta", 3],
          ],
        );
        const detail = () =>
          service.getConversation(owner, {
            conversationId: createInput.conversationId,
            includeRuns: true,
          });
        assert.equal((yield* detail()).runs?.[0]?.text, "I’ll check. ");
        assert.equal((yield* detail()).runs?.[0]?.status, "running");
        yield* service.mutateMemoryEntry(otherOwner, {
          commandId: CommandId.make("retract while streaming"),
          change: {
            action: "retract",
            memoryId: recorded.entry.id,
            expectedRevision: recorded.entry.revision,
          },
        });
        yield* Deferred.succeed(continueStream, undefined);
        assert.isTrue(yield* Fiber.join(worker));
        const final = yield* detail();
        assert.equal(final.runs?.[0]?.status, "completed");
        assert.equal(final.runs?.[0]?.text, "I’ll check. Mira chairs the meeting.");
        assert.equal(final.runSequence, 11);
        assert.equal(rounds, 4);
        assert.deepEqual(final.runs?.[0]?.activity?.slice(-5), [
          {
            kind: "inspection",
            name: "plan.md",
            range: { start: 0, end: 5 },
            durationMs: 0,
            textOffset: 12,
          },
          { kind: "tool", tool: "unknown", error: "unknownTool", durationMs: 0, textOffset: 12 },
          {
            kind: "tool",
            tool: "inspectMaterial",
            error: "invalidArguments",
            durationMs: 0,
            textOffset: 12,
          },
          {
            kind: "tool",
            tool: "inspectMaterial",
            error: "materialNotFound",
            durationMs: 0,
            textOffset: 12,
          },
          {
            kind: "inspection",
            name: "plan.md",
            range: { start: 5, end: 29 },
            durationMs: 0,
            textOffset: 12,
          },
        ]);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect.each(["text", "title", "note"] as const)(
  "fences and commits the stop before aborting a stream with late %s",
  (late) =>
    Effect.gen(function* () {
      const objectId = SilanWorkObjectId.make("stop-note");
      const savedPartial = yield* Deferred.make<AbortSignal>();
      const aborted = yield* Deferred.make<void>();
      const driver = makeSilanLayer((_request, signal) => {
        assert.ok(signal);
        signal.addEventListener("abort", () => Deferred.doneUnsafe(aborted, Effect.void), {
          once: true,
        });
        const lateEvents: ReadonlyArray<SilanModelStreamEvent> =
          late === "text"
            ? [{ type: "textDelta", text: " too late" }, completed]
            : [
                {
                  type: "toolCallCompleted",
                  toolCallId: "late-write",
                  toolName: late === "note" ? "appendToNote" : "setConversationTitle",
                  index: 0,
                  arguments:
                    late === "note"
                      ? { objectId, expectedRevision: 1, markdown: "Too late" }
                      : { title: "Too late", expectedRevision: 2 },
                },
                { type: "completed", finishReason: "tool_calls" },
              ];
        return Stream.concat(
          Stream.make<ReadonlyArray<SilanModelStreamEvent>>(
            started,
            { type: "textDelta", text: "Saved partial" },
            ...(late === "note" ? lateEvents.slice(0, 1) : []),
          ),
          Stream.fromEffect(
            Deferred.succeed(savedPartial, signal).pipe(Effect.andThen(Deferred.await(aborted))),
          ).pipe(
            Stream.flatMap(() =>
              Stream.fromIterable(late === "note" ? lateEvents.slice(1) : lateEvents),
            ),
          ),
        );
      });
      yield* Effect.gen(function* () {
        const service = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const outbox = yield* SilanOutbox;
        const sql = yield* SqlClient.SqlClient;
        yield* registerOwner();
        yield* registerOwner(otherOwner);
        if (late === "note") {
          yield* service.createNotePage(owner, {
            commandId: CommandId.make("stop-note-seed"),
            objectId,
            title: "Stop test",
          });
        }
        yield* service.createConversation(owner, createInput);
        const accepted = yield* service.appendUserMessage(owner, {
          ...generatingInput,
          ...(late === "note" ? { noteReference: { kind: "note" as const, objectId } } : {}),
        });
        assert.ok(accepted.runId);
        const stop = {
          conversationId: accepted.conversation.id,
          runId: accepted.runId,
          commandId: CommandId.make("stop partial"),
        };
        const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
        const signal = yield* Deferred.await(savedPartial);
        const [committed] = yield* sql<{
          text: string;
        }>`SELECT text FROM silan_runs WHERE run_id = ${stop.runId}`;
        assert.equal(committed?.text, late === "note" ? "Saved partial" : "");
        const observed = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: stop.conversationId,
            afterSequence: 2,
          })
          .pipe(Stream.take(2), Stream.runCollect);
        assert.include(observed[1], { type: "textDelta", text: "Saved partial" });
        yield* outbox.enqueue("summary", stop.runId, stop.runId);
        yield* sql`
          CREATE TEMP TRIGGER reject_silan_stop BEFORE INSERT ON silan_command_receipts
          WHEN NEW.operation = 'stopRun'
          BEGIN SELECT RAISE(ABORT, 'test stop rollback'); END
        `;
        assert.isTrue(Exit.isFailure(yield* Effect.exit(service.stopRun(owner, stop))));
        assert.isFalse(signal.aborted);
        yield* sql`DROP TRIGGER reject_silan_stop`;

        const outcomes = yield* Effect.all(
          [
            service.stopRun(owner, stop),
            service.stopRun(otherOwner, stop),
            service.stopRun(otherOwner, { ...stop, commandId: CommandId.make("new stop command") }),
          ],
          { concurrency: "unbounded" },
        );
        assert.isTrue(signal.aborted);
        assert.isTrue(yield* Fiber.join(worker));
        assert.deepEqual(outcomes[0], outcomes[1]);
        assert.deepEqual(outcomes[0].run, outcomes[2].run);
        assert.include(outcomes[0].run, {
          status: "interrupted",
          failure: null,
          text: "Saved partial",
          sequence: 4,
        });
        assert.isFalse(yield* runtime.executeOne("summary"));
        assert.isFalse(yield* runtime.executeOne("foreground"));
        const detail = yield* service.getConversation(otherOwner, {
          conversationId: stop.conversationId,
          includeRuns: true,
        });
        assert.deepEqual(detail.conversation, accepted.conversation);
        assert.equal(detail.sequence, late === "note" ? 3 : 2);
        if (late === "note") {
          const note = yield* service.getNote(owner, { objectId });
          assert.equal(note.page.revision, 1);
          assert.lengthOf(note.blocks, 1);
          const [receipts] = yield* sql<{ count: number }>`
            SELECT count(*) AS count FROM silan_command_receipts WHERE operation = 'mutateNotes'
          `;
          assert.equal(receipts?.count, 1);
        }
        assert.equal(detail.runSequence, 4);
        assert.deepEqual(detail.runs, [outcomes[0].run]);
      }).pipe(Effect.provide(driver.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))));
    }),
);
