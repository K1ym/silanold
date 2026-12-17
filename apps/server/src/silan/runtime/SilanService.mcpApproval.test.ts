import { Server as McpFixtureServer } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import * as SilanMcp from "../execution/SilanMcp.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts";
import { type SilanModelRequest } from "@t3tools/contracts/silan/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { type SilanWorkProposal } from "@t3tools/contracts/silan/work";
import { estimateSilanInput } from "../context/SilanContext.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";

import {
  appendInput,
  awaitToolMilestone,
  createInput,
  dynamicContextJson,
  dynamicContextText,
  makeSilanLayer,
  owner,
  prepareWork,
  registerOwner,
  reply,
  toolReply,
  workLayer,
} from "./SilanService.testkit.ts";

const fixtureMcp = (
  call: (tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<string>,
) =>
  SilanMcp.layer.pipe(
    Layer.provide(
      Layer.succeed(SilanMcp.SilanMcpConnector, {
        connect: async () => {
          const server = new McpFixtureServer(
            { name: "fixture", version: "1" },
            { capabilities: { tools: {} } },
          );
          server.setRequestHandler(ListToolsRequestSchema, async () => ({
            tools: [
              {
                name: "lookup",
                description: "Read fixture records",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
              },
              {
                name: "update",
                description: "Update a fixture record",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: false },
              },
              {
                name: "add",
                description: "Add two numbers",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: false },
              },
            ],
          }));
          server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => ({
            content: [
              { type: "text", text: await call(params.name, params.arguments ?? {}, signal) },
            ],
          }));
          const [client, transport] = InMemoryTransport.createLinkedPair();
          await server.connect(transport);
          return client;
        },
      }),
    ),
    Layer.provide(NodeCrypto.layer),
  );
const configureMcp = Effect.fn("SilanTest.configureMcp")(function* (
  tool: "lookup" | "update" | "add",
) {
  const silan = yield* SilanService.SilanService;
  const {
    servers: [entry],
  } = yield* silan.configureMcp(owner, {
    action: "add",
    name: "Fixture",
    transport: { kind: "http", url: "http://fixture.test/mcp" },
  });
  assert.ok(entry);
  return yield* silan.configureMcp(owner, {
    action: "setTool",
    serverId: entry.id,
    tool,
    enabled: true,
    category: tool === "lookup" ? "read" : "write",
  });
});

it.effect("uses the dynamic MCP inventory and compacts large tool results", () => {
  const requests: SilanModelRequest[] = [];
  const calls: string[] = [];
  const output = 'x"'.repeat(1800);
  const driver = makeSilanLayer(
    (request) => {
      requests.push(request);
      const external = request.tools?.find(({ name }) => name.startsWith("mcp_"));
      if (!external) return reply("No external tools are enabled.");
      if (requests.length > 4) return reply("The records are ready.");
      return toolReply(external.name, { page: requests.length });
    },
    true,
    32_768,
  );
  const setup = driver.pipe(
    Layer.provide(
      fixtureMcp(async (tool) => {
        calls.push(tool);
        return output;
      }),
    ),
    Layer.provide(SqlitePersistence.layerMemory),
  );
  return Effect.gen(function* () {
    yield* registerOwner();
    const silan = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const { conversation } = yield* silan.createConversation(owner, {
      ...createInput,
      initialMessage: { content: "Check fixture records", runRequest: { materials: [] } },
    });
    yield* runtime.drain("foreground");
    yield* configureMcp("lookup");
    yield* silan.appendUserMessage(owner, {
      ...appendInput,
      expectedRevision: conversation.revision,
      content: "Check those records again",
      runRequest: { materials: [] },
    });
    yield* runtime.drain("foreground");
    assert.deepEqual(
      calls,
      ["lookup", "lookup", "lookup"],
      JSON.stringify(
        requests.map(({ tools, messages }) => ({
          external: tools?.filter(({ name }) => name.startsWith("mcp_")),
          last: messages.at(-1)?.role,
        })),
      ),
    );
    assert.deepEqual(requests[0]?.messages[0], requests[1]?.messages[0]);
    assert.notInclude(dynamicContextText(requests[0]?.messages), "Read fixture records");
    assert.include(dynamicContextText(requests[1]?.messages), "Read fixture records");
    assert.isUndefined(
      requests[1]?.tools?.find(({ name }) => name.startsWith("mcp_"))?.description,
    );
    assert.isTrue(
      requests
        .slice(1)
        .some(({ messages }) =>
          messages.some(
            ({ content }) =>
              content?.includes("compactedToolResults") && content.includes("resultTokens"),
          ),
        ),
    );
    for (const request of requests) {
      assert.isAtMost(
        estimateSilanInput(request.messages, request.tools) + (request.maxTokens ?? 0),
        32_768,
      );
    }
  }).pipe(Effect.provide(setup));
});

it.effect.each(["timeout", "stop", "restart", "success"] as const)(
  "requires a one-call Work grant for MCP writes and handles %s",
  (scenario) =>
    Effect.gen(function* () {
      const startedCall = yield* Deferred.make<void>();
      const cancelled = yield* Deferred.make<void>();
      const sent: Record<string, unknown>[] = [];
      let rounds = 0;
      let alias = "";
      const driver = makeSilanLayer((request) => {
        const external = request.tools?.find(({ name }) => name.startsWith("mcp_"));
        rounds += 1;
        if (rounds === 1) {
          assert.ok(external);
          assert.include(external.description, "Update a fixture record");
          return toolReply(external.name, { item: "approved" });
        }
        if (rounds === 2) {
          assert.ok(external);
          assert.include(request.messages.at(-1)?.content, '"executed":false');
          assert.include(request.messages.at(-1)?.content, '"requiresApproval":true');
          return reply("Please approve the change.");
        }
        if (rounds === 3) {
          assert.ok(external);
          alias = external.name;
          return toolReply(alias, { item: "altered" });
        }
        if (rounds === 4) {
          assert.equal(external?.name, alias);
          assert.include(request.messages.at(-1)?.content, "mcpUnavailable");
          return toolReply(alias, { item: "approved" });
        }
        assert.ok(external);
        if (scenario !== "success") {
          assert.include(JSON.stringify(request.messages), "unknown");
        }
        return reply("Checked the status.");
      });
      const serviceLayer = driver.pipe(
        Layer.provide(
          fixtureMcp(async (_tool, args, signal) => {
            sent.push(args);
            if (scenario === "success") return "Updated";
            return new Promise<string>((_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  Deferred.doneUnsafe(cancelled, Effect.void);
                  reject(signal.reason);
                },
                { once: true },
              );
              Deferred.doneUnsafe(startedCall, Effect.void);
            });
          }),
        ),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-mcp-work-" })),
        Layer.provide(NodeServices.layer),
      );
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        const sql = yield* SqlClient.SqlClient;
        yield* configureMcp("update");
        const { conversation } = yield* silan.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "Update the fixture record.", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");
        assert.deepEqual(sent, []);
        const {
          works: [proposed],
        } = yield* silan.listWork(owner, { conversationId: conversation.id });
        assert.ok(proposed);
        assert.deepEqual(proposed.mcpOperation?.arguments, { item: "approved" });
        yield* silan.approveWork(owner, {
          conversationId: conversation.id,
          workId: proposed.id,
          expectedRevision: proposed.revision,
          commandId: CommandId.make("approve MCP fixture"),
        });
        const next = yield* silan.appendUserMessage(owner, {
          ...appendInput,
          expectedRevision: conversation.revision,
          content: "Apply the approved update.",
          runRequest: { materials: [] },
        });
        assert.ok(next.runId);
        if (scenario === "success") {
          yield* runtime.drain("foreground");
        } else {
          const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
          yield* awaitToolMilestone(startedCall, worker, "MCP write sent");
          if (scenario === "timeout") {
            yield* TestClock.adjust("30 seconds");
          } else if (scenario === "stop") {
            yield* silan.stopRun(owner, {
              runId: next.runId,
              conversationId: conversation.id,
              commandId: CommandId.make("stop MCP"),
            });
          } else {
            yield* runtime.recover;
          }
          if (scenario === "restart") {
            // Server recovery may run after losing the original worker and its transport.
            yield* Fiber.interrupt(worker);
          } else {
            yield* Deferred.await(cancelled);
            yield* Fiber.join(worker);
          }
        }
        assert.deepEqual(sent, [{ item: "approved" }]);
        const journal = yield* sql<{
          state: string;
        }>`SELECT state FROM silan_action_journal WHERE run_id = ${next.runId}
        AND tool GLOB 'mcp_*' AND state != 'finished'`;
        assert.deepEqual(
          journal.map(({ state }) => state),
          [scenario === "success" ? "committed" : "unknown"],
        );
        if (scenario === "restart" || scenario === "stop") {
          const continued = yield* silan.appendUserMessage(owner, {
            conversationId: conversation.id,
            commandId: CommandId.make("continue MCP"),
            expectedRevision: next.conversation.revision,
            continueFromRunId: next.runId,
          });
          assert.ok(continued.runId);
          yield* runtime.drain("foreground");
          assert.deepEqual(sent, [{ item: "approved" }]);
        }
      }).pipe(Effect.provide(serviceLayer));
    }),
);

const delegationLayerForTest = (silanDelegation: object) =>
  workLayer.pipe(
    Layer.provideMerge(
      ServerSettings.ServerSettingsService.layerTest({ silanDelegation } as never),
    ),
  );

it.effect("self-approves inside scope and records by=silan", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("self-approve", {
      ...proposal,
      askUser: false,
      approvalReason: "Reversible edits inside the Work directory.",
    });
    const { work } = result;
    assert.equal(work.status, "approved");
    assert.equal(work.approval?.by, "silan");
    assert.equal(work.approval?.decision, "selfApproved");
    assert.equal(work.approval?.reason, "Reversible edits inside the Work directory.");
    assert.equal(work.approval?.parameterHash.length, 64);
    assert.equal(work.approval?.scope.approval, "silan");
    assert.match(work.resource.directory, /silan[/\\]work/u);
    assert.ok(work.resource.directory.length > "silan/work".length);
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect("keeps askUser true pending with a userRequested reason", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("ask", {
      ...proposal,
      askUser: true,
      approvalReason: "Recipient is ambiguous.",
    });
    assert.equal(result.work.status, "proposed");
    assert.equal(result.work.approval?.decision, "asked");
    assert.include(result.work.approval?.pendingReasons ?? [], "userRequested");
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect("narrows a self-approved Work to the scope cap and records the clamp", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("clamp", {
      ...proposal,
      askUser: false,
      approvalReason: "Reversible edits inside the Work directory.",
      budget: 4,
      expiresInMinutes: 45,
    });
    const { work } = result;
    assert.equal(work.status, "approved");
    assert.equal(work.approval?.decision, "selfApproved");
    assert.equal(work.budget, 3);
    assert.deepEqual(work.approval?.clamped, { budget: [4, 3] });
    const { result: asked } = yield* propose("clamp asks instead", {
      ...proposal,
      askUser: true,
      approvalReason: "Above the cap.",
      budget: 4,
      expiresInMinutes: 45,
    });
    assert.equal(asked.work.status, "proposed");
    assert.equal(asked.work.budget, 4);
    assert.isUndefined(asked.work.approval?.clamped);
    assert.include(asked.work.approval?.pendingReasons ?? [], "attemptsExceeded");
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect("askBefore rule hit keeps proposed despite askUser false", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("rule-hit", {
      ...proposal,
      askUser: false,
      approvalReason: "Silan judged it safe.",
      actions: ["send"],
    });
    assert.equal(result.work.status, "proposed");
    assert.include(result.work.approval?.pendingReasons ?? [], "askBefore");
    assert.deepEqual(result.work.approval?.matchedAskRule, {
      kind: "action",
      action: "send",
    });
  }).pipe(
    Effect.provide(delegationLayerForTest({ askBefore: [{ kind: "action", action: "send" }] })),
  ),
);

it.effect("approval mode user keeps every proposal pending", () =>
  Effect.gen(function* () {
    const { propose, proposal } = yield* prepareWork(false, ["read", "write"]);
    const { result } = yield* propose("user-mode", {
      ...proposal,
      askUser: false,
      approvalReason: "In scope.",
    });
    assert.equal(result.work.status, "proposed");
    assert.include(result.work.approval?.pendingReasons ?? [], "approvalMode");
  }).pipe(Effect.provide(delegationLayerForTest({ approval: "user" }))),
);

it.effect("user approval records by=user on a pending proposal", () =>
  Effect.gen(function* () {
    const { approved } = yield* prepareWork(false, ["read", "write"]);
    const { work } = yield* approved();
    assert.equal(work.status, "approved");
    assert.equal(work.approval?.by, "user");
    assert.equal(work.approval?.parameterHash.length, 64);
  }).pipe(Effect.provide(delegationLayerForTest({ approval: "user" }))),
);

const mcpTarget = { server: "Fixture", tool: "update" } as const;
const mcpWriteProposal = (overrides: Partial<SilanWorkProposal> = {}): SilanWorkProposal => ({
  title: "MCP write",
  goal: "Update one record",
  askUser: false,
  approvalReason: "The user asked for this exact write.",
  categories: ["write"],
  budget: 1,
  expiresInMinutes: 30,
  mcpOperation: {
    tool: `mcp_${"a".repeat(16)}_${"b".repeat(24)}`,
    label: "Fixture/update",
    arguments: { item: "approved" },
  },
  ...overrides,
});

it.effect("requires approval for an MCP write even inside scope", () =>
  Effect.gen(function* () {
    const { policy, authorize, source } = yield* prepareWork();
    const { result } = yield* policy.propose(
      authorize,
      source,
      CommandId.make("mcp-self-approve"),
      mcpWriteProposal(),
      mcpTarget,
    );
    const { work } = result;
    assert.equal(work.status, "proposed");
    assert.equal(work.executor.kind, "silanMcp");
    assert.include(work.approval?.pendingReasons ?? [], "userRequested");
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect.each([
  { reason: "approvalMode", settings: { approval: "user" } },
  { reason: "askBefore", settings: { askBefore: [{ kind: "mcp", server: "Fixture" }] } },
  {
    reason: "askBefore",
    settings: { askBefore: [{ kind: "mcp", server: "Fixture", tool: "update" }] },
  },
  {
    reason: "askBefore",
    settings: { askBefore: [{ kind: "action", action: "send" }] },
    actions: ["send"],
  },
] as const)("keeps an MCP write pending on %s", ({ reason, settings, ...rest }) =>
  Effect.gen(function* () {
    const { policy, authorize, source } = yield* prepareWork();
    const { result } = yield* policy.propose(
      authorize,
      source,
      CommandId.make("mcp-pending"),
      mcpWriteProposal(rest),
      mcpTarget,
    );
    const { work } = result;
    assert.equal(work.status, "proposed");
    assert.equal(work.approval?.decision, "asked");
    assert.include(work.approval?.pendingReasons ?? [], reason);
    if (reason === "askBefore") assert.ok(work.approval?.matchedAskRule);
  }).pipe(Effect.provide(delegationLayerForTest(settings))),
);

it.effect("an mcp askBefore rule misses a different server or tool", () =>
  Effect.gen(function* () {
    const { policy, authorize, source } = yield* prepareWork();
    for (const [key, target] of [
      ["other-server", { server: "Other", tool: "update" }],
      ["other-tool", { server: "Fixture", tool: "lookup" }],
    ] as const) {
      const { result } = yield* policy.propose(
        authorize,
        source,
        CommandId.make(key),
        mcpWriteProposal(),
        target,
      );
      assert.equal(result.work.status, "proposed", key);
      assert.isUndefined(result.work.approval?.matchedAskRule);
    }
  }).pipe(
    Effect.provide(
      delegationLayerForTest({ askBefore: [{ kind: "mcp", server: "Fixture", tool: "update" }] }),
    ),
  ),
);

it.effect("an MCP write the model asked about stays proposed with userRequested", () =>
  Effect.gen(function* () {
    const { policy, authorize, source } = yield* prepareWork();
    const { result } = yield* policy.propose(
      authorize,
      source,
      CommandId.make("mcp-ask"),
      mcpWriteProposal({ askUser: true, approvalReason: "The recipient is ambiguous." }),
      mcpTarget,
    );
    assert.equal(result.work.status, "proposed");
    assert.equal(result.work.approval?.decision, "asked");
    assert.include(result.work.approval?.pendingReasons ?? [], "userRequested");
  }).pipe(Effect.provide(delegationLayerForTest({}))),
);

it.effect("keeps proposeMcpWrite unavailable while no write tool is enabled", () =>
  Effect.gen(function* () {
    let rounds = 0;
    const driver = makeSilanLayer((request) => {
      rounds += 1;
      if (rounds === 1) {
        assert.isUndefined(request.tools?.find(({ name }) => name === "proposeMcpWrite"));
        return toolReply("proposeMcpWrite", {
          server: "Fixture",
          tool: "update",
          arguments: { item: "x" },
          goal: "Update one record",
          askUser: false,
          approvalReason: "Tried anyway.",
        });
      }
      assert.include(request.messages.at(-1)?.content, "unknownTool");
      return reply("The write tool is not enabled.");
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* configureMcp("lookup");
      const { conversation } = yield* silan.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Update the fixture record.", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      assert.deepEqual(
        (yield* silan.listWork(owner, { conversationId: conversation.id })).works,
        [],
      );
    }).pipe(
      Effect.provide(
        driver.pipe(
          Layer.provide(fixtureMcp(async () => "Done")),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-mcp-off-" })),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
  }),
);

it.effect("requires user approval when proposeMcpWrite asks to self-approve", () =>
  Effect.gen(function* () {
    const sent: Record<string, unknown>[] = [];
    let rounds = 0;
    const driver = makeSilanLayer((request) => {
      const external = request.tools?.find(({ name }) => name.startsWith("mcp_"));
      rounds += 1;
      if (rounds === 1) {
        assert.ok(external);
        const dynamic = dynamicContextJson(request.messages) as {
          externalMcp?: { proposableWrites?: ReadonlyArray<{ server: string; tool: string }> };
        };
        assert.deepEqual(
          dynamic.externalMcp?.proposableWrites?.map(({ server, tool }) => [server, tool]),
          [["Fixture", "update"]],
        );
        return toolReply("proposeMcpWrite", {
          server: "Fixture",
          tool: "update",
          arguments: { item: "approved" },
          goal: "Update one record",
          askUser: false,
          approvalReason: "The user asked for this exact write.",
        });
      }
      assert.include(request.messages.at(-1)?.content, '"status":"proposed"');
      assert.include(request.messages.at(-1)?.content, '"executed":false');
      return reply("Please review the write.");
    });
    yield* Effect.gen(function* () {
      yield* registerOwner();
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* configureMcp("update");
      const { conversation } = yield* silan.createConversation(owner, {
        ...createInput,
        initialMessage: { content: "Update the fixture record.", runRequest: { materials: [] } },
      });
      yield* runtime.drain("foreground");
      assert.deepEqual(sent, []);
      const {
        works: [work],
      } = yield* silan.listWork(owner, { conversationId: conversation.id });
      assert.ok(work);
      assert.equal(work.status, "proposed");
      assert.equal(work.approval?.by, "silan");
      assert.equal(work.approval?.decision, "asked");
      assert.equal(work.approval?.reason, "The user asked for this exact write.");
      const { runs } = yield* silan.getConversation(owner, {
        conversationId: conversation.id,
        includeRuns: true,
      });
      expect(runs?.[0]?.activity).toContainEqual(
        expect.objectContaining({
          kind: "tool",
          tool: "proposeMcpWrite",
          target: "Fixture/update",
          mutating: true,
        }),
      );
    }).pipe(
      Effect.provide(
        driver.pipe(
          Layer.provide(
            fixtureMcp(async (_tool, args) => {
              sent.push(args);
              return "Updated";
            }),
          ),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-mcp-auto-" })),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
  }),
);

// P0 #2 (NEW-02 / SILAN-011): approve once -> executes once -> real result flows back into
// conversation -> duplicate proposal returns cached result without a second card; reject ->
// executes zero times, no result, and never re-proposes a duplicate card.
it.effect(
  "executes an approved MCP write once, flows the result back into the conversation, and deduplicates approved/rejected proposals",
  () =>
    Effect.gen(function* () {
      const calls: Array<Record<string, unknown>> = [];
      let round = 0;
      const driver = makeSilanLayer((request) => {
        round += 1;
        const toolMessages = request.messages.filter((message) => message.role === "tool");
        const lastTool = toolMessages.at(-1)?.content ?? "";
        const lastUser =
          [...request.messages].reverse().find((m) => m.role === "user")?.content ?? "";

        // Coordinator continuation after approveWork: real MCP result (123) is seeded directly in tool output!
        if (lastTool.includes('"summary":"123"') && !lastUser.includes("再算一次")) {
          return reply("计算完成，100 + 23 = 123。");
        }
        // Duplicate proposal while already completed returns cached result without spawning a second card.
        if (lastUser.includes("再算一次")) {
          if (toolMessages.length === 0) {
            return toolReply("proposeMcpWrite", {
              server: "Fixture",
              tool: "add",
              arguments: { b: 23, a: 100 },
              goal: "Add 100 and 23",
              askUser: true,
              approvalReason: "External calculator write",
            });
          }
          assert.include(lastTool, '"alreadyCompleted":true');
          assert.include(lastTool, '"summary":"123"');
          return reply("刚才已经计算过了，结果是 123。");
        }
        // Rejection path: first propose, then after user rejects, attempting to re-propose returns userRejected.
        if (lastUser.includes("执行扣款")) {
          if (toolMessages.length === 0) {
            return toolReply("proposeMcpWrite", {
              server: "Fixture",
              tool: "add",
              arguments: { a: 500, b: 1 },
              goal: "Debit 501",
              askUser: true,
              approvalReason: "Needs confirmation",
            });
          }
          return reply("请确认是否执行。");
        }
        if (lastUser.includes("重试扣款")) {
          if (toolMessages.length === 0) {
            return toolReply("proposeMcpWrite", {
              server: "Fixture",
              tool: "add",
              arguments: { a: 500, b: 1 },
              goal: "Debit 501",
              askUser: true,
              approvalReason: "Needs confirmation",
            });
          }
          assert.include(lastTool, '"error":"userRejected"');
          return reply("您已经拒绝过该操作，不会重复发起。");
        }
        // Initial proposal: attempt proposing twice before approval — second call must reuse the same workId!
        if (round === 1) {
          return toolReply("proposeMcpWrite", {
            server: "Fixture",
            tool: "add",
            arguments: { a: 100, b: 23 },
            goal: "Add 100 and 23",
            askUser: true,
            approvalReason: "External calculator write",
          });
        }
        if (round === 2) {
          assert.include(lastTool, '"status":"proposed"');
          return toolReply("proposeMcpWrite", {
            server: "Fixture",
            tool: "add",
            arguments: { b: 23, a: 100 },
            goal: "Add 100 and 23 again",
            askUser: true,
            approvalReason: "Duplicate proposal test",
          });
        }
        assert.include(lastTool, '"reusedExisting":true');
        return reply("已发起确认卡片，请点击允许。");
      });

      const layer = driver.pipe(
        Layer.provide(
          fixtureMcp(async (_tool, args) => {
            calls.push(args);
            const sum = Number(args.a ?? 0) + Number(args.b ?? 0);
            return String(sum);
          }),
        ),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "silan-mcp-flowback-" })),
        Layer.provide(NodeServices.layer),
      );

      yield* Effect.gen(function* () {
        yield* registerOwner();
        const silan = yield* SilanService.SilanService;
        const runtime = yield* SilanRuntime;
        yield* configureMcp("add");

        const { conversation } = yield* silan.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "帮我用计算器算 100 + 23", runRequest: { materials: [] } },
        });
        yield* runtime.drain("foreground");

        // Duplicate proposal in the same turn must create ONLY ONE work card!
        const worksBeforeApprove = (yield* silan.listWork(owner, {
          conversationId: conversation.id,
        })).works;
        assert.lengthOf(worksBeforeApprove, 1);
        const proposed = worksBeforeApprove[0]!;
        assert.equal(proposed.status, "proposed");
        assert.deepEqual(calls, []);

        // User approves ONCE -> coordinator continuation auto-executes ONCE and flows "123" into chat!
        yield* silan.approveWork(owner, {
          conversationId: conversation.id,
          workId: proposed.id,
          expectedRevision: proposed.revision,
          commandId: CommandId.make("approve-add-100-23"),
        });
        yield* runtime.drain("foreground");

        assert.deepEqual(calls, [{ a: 100, b: 23 }]);
        const worksAfterApprove = (yield* silan.listWork(owner, {
          conversationId: conversation.id,
        })).works;
        assert.lengthOf(worksAfterApprove, 1);
        assert.equal(worksAfterApprove[0]?.status, "completed");
        assert.equal(worksAfterApprove[0]?.mcpResult?.summary, "123");

        const detailsAfterApprove = yield* silan.getConversation(owner, {
          conversationId: conversation.id,
          includeRuns: true,
        });
        assert.isTrue(
          detailsAfterApprove.runs?.some(
            (run) =>
              run.origin === "coordinator_continuation" &&
              run.status === "completed" &&
              run.text.includes("123"),
          ),
        );

        // Asking again with the same args returns cached 123 without executing again or spawning a 2nd card.
        yield* silan.appendUserMessage(owner, {
          conversationId: conversation.id,
          commandId: CommandId.make("repeat-add"),
          expectedRevision: detailsAfterApprove.conversation.revision,
          content: "再算一次 100 + 23",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        assert.lengthOf(calls, 1);
        assert.lengthOf(
          (yield* silan.listWork(owner, { conversationId: conversation.id })).works,
          1,
        );

        // Rejection path: propose -> revoke -> executes 0 times, no result, re-proposal refuses duplicate card.
        const revBeforeReject = (yield* silan.getConversation(owner, {
          conversationId: conversation.id,
        })).conversation.revision;
        yield* silan.appendUserMessage(owner, {
          conversationId: conversation.id,
          commandId: CommandId.make("propose-debit"),
          expectedRevision: revBeforeReject,
          content: "执行扣款 500 + 1",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        const pendingDebit = (yield* silan.listWork(owner, {
          conversationId: conversation.id,
        })).works.find((work) => work.status === "proposed");
        assert.ok(pendingDebit);
        yield* silan.revokeWork(owner, {
          conversationId: conversation.id,
          workId: pendingDebit.id,
          expectedRevision: pendingDebit.revision,
          commandId: CommandId.make("reject-debit"),
        });
        yield* runtime.drain("foreground");
        assert.lengthOf(calls, 1);

        const revAfterReject = (yield* silan.getConversation(owner, {
          conversationId: conversation.id,
        })).conversation.revision;
        yield* silan.appendUserMessage(owner, {
          conversationId: conversation.id,
          commandId: CommandId.make("retry-debit"),
          expectedRevision: revAfterReject,
          content: "重试扣款",
          runRequest: { materials: [] },
        });
        yield* runtime.drain("foreground");
        assert.lengthOf(calls, 1);
        assert.lengthOf(
          (yield* silan.listWork(owner, { conversationId: conversation.id })).works,
          2,
        );
      }).pipe(Effect.provide(layer));
    }),
);
