import { assert, expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, CommandId, EnvironmentId } from "@t3tools/contracts";
import { SilanPrincipalId } from "@t3tools/contracts/silan/domain";
import {
  type SilanModelToolCall,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";

import {
  createInput,
  generatingInput,
  makeSilanLayer,
  owner,
  prepareWork,
  registerOwner,
  reply,
  started,
  workLayer,
} from "./SilanService.testkit.ts";

it.effect("binds Work approval to the owner, environment, work, category and parameters", () =>
  Effect.gen(function* () {
    const { service, policy, authorize, approval, approved, propose, result } =
      yield* prepareWork();
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    assert.isFalse(yield* fs.exists(path.join(config.baseDir, "silan", "work")));
    expect(yield* policy.grant(authorize, approval.workId, "read").pipe(Effect.flip)).toMatchObject(
      {
        reason: "notApproved",
      },
    );
    const guest = { ...owner, scopes: [AuthOrchestrationReadScope] };
    const peer = { ...owner, peerLink: true as const };
    const mcp = { ...owner, subject: "mcp-client" };
    for (const caller of [guest, peer, mcp]) {
      const request = { conversationId: approval.conversationId };
      const denied = yield* Effect.all([
        Effect.flip(service.approveWork(caller, approval)),
        Effect.flip(service.revokeWork(caller, approval)),
        Effect.flip(service.listWork(caller, request)),
      ]);
      assert.deepEqual(
        denied.map(({ _tag }) => _tag),
        Array(3).fill("SilanAccessDeniedError"),
      );
    }
    assert.deepEqual((yield* propose("proposal")).result, result);
    const denied = (yield* propose("denial")).result.work;
    const denial = { ...approval, workId: denied.id, commandId: CommandId.make("deny") };
    assert.equal((yield* service.revokeWork(owner, denial)).work.status, "revoked");
    expect(
      yield* service
        .approveWork(owner, { ...denial, commandId: approval.commandId })
        .pipe(Effect.flip),
    ).toMatchObject({
      reason: "revisionConflict",
    });

    const { work, action, grant } = yield* approved();
    assert.deepEqual((yield* service.approveWork(owner, approval)).work, work);
    const actor = yield* authorize;
    for (const other of [
      { ...actor, environmentId: EnvironmentId.make("different") },
      { ...actor, principalId: SilanPrincipalId.make("different") },
    ]) {
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(policy.check(Effect.succeed(other), grant, action))),
      );
    }
    const another = (yield* propose("another")).result.work;
    yield* service.approveWork(owner, {
      ...approval,
      workId: another.id,
      commandId: CommandId.make("approve-another"),
    });
    expect(
      yield* policy.check(authorize, grant, { ...action, workId: another.id }).pipe(Effect.flip),
    ).toMatchObject({
      reason: "denied",
    });
    expect(
      yield* policy.check(authorize, grant, { ...action, category: "write" }).pipe(Effect.flip),
    ).toMatchObject({
      reason: "denied",
    });
    for (const parameters of [
      { ...action.parameters, goal: "Send the data elsewhere" },
      { ...action.parameters, cwd: "/other" },
    ]) {
      expect(
        yield* policy.check(authorize, grant, { ...action, parameters }).pipe(Effect.flip),
      ).toMatchObject({
        reason: "parametersChanged",
      });
    }
  }).pipe(Effect.provide(workLayer)),
);

// SILAN-025: workbench "Approve all" approves each proposed Work in turn with
// the revisions from one list snapshot; one approval must not stale the next.
it.effect("batch-approves several pending Works from one list snapshot", () =>
  Effect.gen(function* () {
    const { service, propose, proposal, approval, result } = yield* prepareWork();
    const second = (yield* propose("proposal-outline", {
      ...proposal,
      title: "Outline",
      goal: "Draft an outline",
    })).result.work;
    const third = (yield* propose("proposal-checklist", {
      ...proposal,
      title: "Checklist",
      goal: "Draft a checklist",
    })).result.work;
    const conversationId = approval.conversationId;
    const snapshot = (yield* service.listWork(owner, { conversationId })).works.filter(
      (work) => work.status === "proposed",
    );
    assert.sameMembers(
      snapshot.map((work) => work.id),
      [result.work.id, second.id, third.id],
    );
    const batch = snapshot.map((work, index) => ({
      conversationId: work.conversationId,
      workId: work.id,
      expectedRevision: work.revision,
      commandId: CommandId.make(`batch-approve-${index}`),
      startImmediately: false,
    }));
    for (const input of batch) {
      assert.equal((yield* service.approveWork(owner, input)).work.status, "approved");
    }
    const after = (yield* service.listWork(owner, { conversationId })).works;
    for (const { workId } of batch) {
      assert.equal(after.find((work) => work.id === workId)?.status, "approved");
    }
    // A retried batch replays each receipt instead of failing or approving twice.
    for (const input of batch) {
      const replay = yield* service.approveWork(owner, input);
      assert.equal(replay.work.revision, after.find((work) => work.id === input.workId)?.revision);
    }
  }).pipe(Effect.provide(workLayer)),
);

it.effect("copies only bounded, explicitly pinned material and Notes exports on approval", () =>
  Effect.gen(function* () {
    const { policy, authorize, proposal, approved, source, material } = yield* prepareWork(true);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const input of [
      { ...proposal, materialIds: ["../../secret"] },
      { ...proposal, budget: 9 },
      { ...proposal, expiresInMinutes: 61 },
    ]) {
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(policy.propose(authorize, source, CommandId.make("invalid"), input)),
        ),
      );
    }
    const { work } = yield* approved();
    assert.deepEqual(
      work.inputs.map(({ source }) => source.kind),
      ["material", "note"],
    );
    assert.equal(
      yield* fs.readFileString(path.join(work.resource.directory, "inputs/1.txt")),
      material.text,
    );
    assert.include(
      yield* fs.readFileString(path.join(work.resource.directory, "inputs/2.md")),
      "Meeting notes for the summary.",
    );
  }).pipe(Effect.provide(workLayer)),
);

it.effect("rejects directory escapes and only narrows issued Work grants", () =>
  Effect.gen(function* () {
    const { policy, authorize, approved } = yield* prepareWork();
    const { action, grant } = yield* approved();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const outside = yield* fs.realPath(config.baseDir);
    const link = path.join(action.directory, "link");
    const subdirectory = path.join(action.directory, "child");
    yield* fs.symlink(outside, link);
    yield* fs.makeDirectory(subdirectory);
    for (const directory of [
      outside,
      link,
      action.directory + "/../" + path.basename(action.directory),
    ]) {
      expect(
        yield* policy.check(authorize, grant, { ...action, directory }).pipe(Effect.flip),
      ).toMatchObject({
        reason: "invalidScope",
      });
    }
    const child = yield* policy.narrow(grant, {
      ...grant,
      resource: { ...grant.resource, directory: subdirectory },
      budget: 1,
      expiresAt: DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 1 })),
    });
    for (const widened of [
      { ...child, resource: grant.resource },
      { ...child, category: "write" as const },
      { ...child, budget: 2 },
      { ...child, expiresAt: grant.expiresAt },
    ]) {
      expect(yield* policy.narrow(child, widened).pipe(Effect.flip)).toMatchObject({
        reason: "invalidScope",
      });
    }
    const scoped = { ...action, directory: subdirectory };
    yield* policy.check(authorize, child, scoped);
    expect(
      yield* policy
        .check(authorize, { ...child, resource: grant.resource }, action)
        .pipe(Effect.flip),
    ).toMatchObject({ reason: "denied" });
    const reserved = yield* policy.claim(authorize, child, scoped);
    expect(yield* policy.claim(authorize, child, scoped).pipe(Effect.flip)).toMatchObject({
      reason: "budgetExhausted",
    });
    const complete = policy.commitResult(
      authorize,
      grant.workId,
      reserved.id,
      Effect.succeed("ok"),
    );
    assert.equal((yield* complete).work.status, "completed");
    expect(yield* Effect.flip(complete)).toMatchObject({ reason: "notApproved" });
  }).pipe(Effect.provide(workLayer)),
);

it.effect("checks expiry and budget again when Work reaches execution", () =>
  Effect.gen(function* () {
    const { service, policy, authorize, approval, approved } = yield* prepareWork();
    const { action, grant } = yield* approved();
    yield* policy.check(authorize, grant, action);
    const claimed = yield* Effect.all(
      Array.from({ length: 3 }, () => policy.claim(authorize, grant, action).pipe(Effect.result)),
      { concurrency: "unbounded" },
    );
    assert.lengthOf(
      claimed.filter((result) => result._tag === "Success"),
      2,
    );
    expect(claimed.find((result) => result._tag === "Failure")).toMatchObject({
      failure: { reason: "budgetExhausted" },
    });
    yield* TestClock.adjust("5 minutes");
    expect(yield* policy.claim(authorize, grant, action).pipe(Effect.flip)).toMatchObject({
      reason: "expired",
    });
    assert.equal((yield* service.listWork(owner, approval)).works[0]?.status, "expired");
  }).pipe(Effect.provide(workLayer)),
);

it.effect("revokes queued Work and fences late results", () =>
  Effect.gen(function* () {
    const { service, policy, authorize, approval, approved } = yield* prepareWork();
    const { work, action, grant } = yield* approved();
    const { id } = yield* policy.claim(authorize, grant, action);
    const queued = policy.claim(authorize, grant, action);
    const ready = yield* Deferred.make<void>();
    const resultArrived = yield* Deferred.make<void>();
    const late = yield* Effect.gen(function* () {
      yield* Deferred.succeed(ready, undefined);
      yield* Deferred.await(resultArrived);
      return yield* policy.commitResult(
        authorize,
        work.id,
        id,
        Effect.die("Late result was committed"),
      );
    }).pipe(Effect.result, Effect.forkScoped);
    yield* Deferred.await(ready);
    const revoked = yield* service.revokeWork(owner, {
      ...approval,
      expectedRevision: work.revision,
      commandId: CommandId.make("revoke"),
    });
    assert.equal(revoked.work.status, "revoked");
    expect(yield* Effect.flip(queued)).toMatchObject({ reason: "notApproved" });
    yield* Deferred.succeed(resultArrived, undefined);
    expect(yield* Fiber.join(late)).toMatchObject({ failure: { reason: "notApproved" } });
  }).pipe(Effect.provide(workLayer)),
);

it.effect("binds acceptance criteria and workspace paths to Work approval", () =>
  Effect.gen(function* () {
    const acceptance = [
      { description: "CSV exists", check: { kind: "fileExists", path: "totals.csv" } },
    ] as const;
    const { propose, proposal, policy, authorize, approved } = yield* prepareWork(
      false,
      ["read", "write"],
      acceptance,
    );
    for (const path of [
      "../private.csv",
      "/tmp/private.csv",
      "nested/../../private.csv",
      "nested\\private.csv",
      ".git/config",
    ]) {
      expect(
        yield* propose("escape", {
          ...proposal,
          acceptance: [{ ...acceptance[0], check: { kind: "fileExists", path } }],
        }).pipe(Effect.flip),
      ).toMatchObject({ reason: "invalidScope" });
    }
    const { action, grant } = yield* approved();
    expect(
      yield* policy
        .check(authorize, grant, {
          ...action,
          parameters: {
            ...action.parameters,
            acceptance: [{ ...acceptance[0], description: "A different requirement" }],
          },
        })
        .pipe(Effect.flip),
    ).toMatchObject({ reason: "parametersChanged" });
  }).pipe(Effect.provide(workLayer)),
);

it.effect("a model can propose Work but cannot approve or revoke its own Work", () => {
  let step = 0;
  const tool = (toolName: string, args: SilanModelToolCall["arguments"]) =>
    Stream.fromIterable<SilanModelStreamEvent>([
      started,
      { type: "toolCallCompleted", toolCallId: toolName, index: 0, toolName, arguments: args },
      { type: "completed", finishReason: "tool_calls" },
    ]);
  const driver = makeSilanLayer((request) => {
    const names = request.tools?.map(({ name }) => name) ?? [];
    if (step === 0) {
      assert.include(names, "proposeWork");
      assert.notInclude(names, "startWork");
      assert.notInclude(names, "checkWork");
      assert.notInclude(names, "cancelWork");
      assert.notInclude(names, "verifyWork");
      assert.notInclude(names, "readWorkFile");
      assert.notInclude(names, "recordJudgement");
    } else {
      assert.includeMembers(names, [
        "proposeWork",
        "startWork",
        "checkWork",
        "cancelWork",
        "verifyWork",
        "readWorkFile",
        "recordJudgement",
      ]);
    }
    assert.notInclude(names, "approveWork");
    assert.notInclude(names, "revokeWork");
    assert.notInclude(names, "acceptWork");
    assert.notInclude(names, "rejectWork");
    const response = request.messages.findLast(({ role }) => role === "tool");
    switch (step++) {
      case 0:
        return tool("proposeWork", {
          title: "Summarize the data",
          goal: "Produce a short summary",
          categories: ["read", "write"],
          acceptance: [{ description: "The result includes totals" }],
          budget: 1,
          expiresInMinutes: 10,
        });
      case 1:
        assert.include(JSON.parse(response!.content as string), { status: "proposed" });
        return tool("approveWork", { workId: JSON.parse(response!.content as string).workId });
      case 2:
        return tool("revokeWork", {});
      case 3:
        return tool("acceptWork", {});
      case 4:
        assert.match(response!.content as string, /unknownTool/u);
        return tool("rejectWork", {});
      case 5:
        assert.match(response!.content as string, /unknownTool/u);
      default:
        return reply("The proposal is ready.");
    }
  });
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* service.createConversation(owner, createInput);
    yield* service.appendUserMessage(owner, generatingInput);
    yield* runtime.drain("foreground");
    const { works } = yield* service.listWork(owner, {
      conversationId: createInput.conversationId,
    });
    assert.equal(works[0]?.status, "proposed");
    assert.equal(step, 6);
  }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
});
