import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { EnvironmentId } from "@t3tools/contracts";
import { SilanPrincipalId, SilanScopeId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as SilanCredentials from "../foundation/SilanCredentials.ts";
import * as SilanMcp from "./SilanMcp.ts";

it.effect(
  "discovers MCP tools disabled and rechecks activation and write policy before invocation",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      const connect = async () => {
        const server = new Server(
          { name: "fixture", version: "1" },
          { capabilities: { tools: {} } },
        );
        server.setRequestHandler(ListToolsRequestSchema, async () => ({
          tools: [
            {
              name: "lookup",
              description: "Find the fixture",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: true },
            },
            {
              name: "update",
              description: "Update one item",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: false },
            },
          ],
        }));
        server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
          calls += 1;
          return { content: [{ type: "text", text: `fixture ${params.name}` }] };
        });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        return clientTransport;
      };
      yield* Effect.gen(function* () {
        const mcp = yield* SilanMcp.SilanMcp;
        const authorize = Effect.succeed({
          environmentId: EnvironmentId.make("mcp-test"),
          ownerScope: SilanScopeId.make("local-owner"),
          principalId: SilanPrincipalId.make("local-owner"),
        });
        const {
          servers: [server],
        } = yield* mcp.configure(authorize, {
          action: "add",
          name: "Fixture",
          transport: { kind: "http", url: "http://127.0.0.1/mcp" },
        });
        assert.ok(server);
        assert.deepEqual(
          server.tools.map(({ name, enabled, category }) => [name, enabled, category]),
          [
            ["lookup", false, "read"],
            ["update", false, "write"],
          ],
        );
        assert.deepEqual((yield* mcp.available(authorize)).tools, []);
        yield* mcp.configure(authorize, {
          action: "setTool",
          serverId: server.id,
          tool: "lookup",
          enabled: true,
          category: "read",
        });
        yield* mcp.configure(authorize, {
          action: "setTool",
          serverId: server.id,
          tool: "update",
          enabled: true,
          category: "write",
        });
        const {
          tools: [tool, ...unauthorized],
          proposableWrites,
          canProposeWrite,
        } = yield* mcp.available(authorize);
        assert.isTrue(canProposeWrite);
        assert.deepEqual(proposableWrites, [
          {
            server: "Fixture",
            tool: "update",
          },
        ]);
        assert.ok(tool);
        const [write] = unauthorized;
        assert.ok(write);
        assert.deepEqual(write.parameters, { type: "object" });
        assert.equal(write.description, "Update one item");
        assert.deepEqual(write.approvedArguments, []);
        assert.equal(
          (yield* Effect.result(mcp.invoke(authorize, write.name, {}, "write")))._tag,
          "Failure",
        );
        assert.equal(calls, 0);
        assert.equal(tool.description, "Find the fixture");
        assert.deepEqual(yield* mcp.invoke(authorize, tool.name, {}), {
          content: [{ type: "text", text: "fixture lookup" }],
        });
        yield* mcp.configure(authorize, {
          action: "setTool",
          serverId: server.id,
          tool: "lookup",
          enabled: false,
          category: "read",
        });
        assert.equal((yield* Effect.result(mcp.invoke(authorize, tool.name, {})))._tag, "Failure");
        assert.equal(calls, 1);
        for (const permission of ["readOnly", "approveWrites"] as const) {
          const { servers } = yield* mcp.configure(authorize, {
            action: "add",
            name: permission,
            permission,
            transport: { kind: "http", url: "http://127.0.0.1/mcp" },
          });
          const added = servers.find((entry) => entry.name === permission);
          assert.deepEqual(
            added?.tools.map((entry) => entry.enabled),
            [true, permission === "approveWrites"],
          );
        }
      }).pipe(
        Effect.provide(
          SilanMcp.layer.pipe(
            Layer.provide(Layer.succeed(SilanMcp.SilanMcpConnector, { connect })),
            Layer.provide(SqlitePersistence.layerMemory),
            Layer.provide(NodeCrypto.layer),
          ),
        ),
      );
    }),
);

it.effect(
  "binds MCP credentials by credentialId, resolves at call time across rotation/revocation/space isolation, redacts tool output, and records audit rows",
  () => {
    const tokenV1 = "ghp_mcpBoundInitialTokenValue1111";
    const tokenV2 = "ghp_mcpBoundRotatedTokenValue2222";
    const spaceA = SilanSpaceId.make("mcp-space-a");
    const spaceB = SilanSpaceId.make("mcp-space-b");
    const observedConnections: Array<{
      readonly env: Readonly<Record<string, string>>;
      readonly headers: Readonly<Record<string, string>>;
    }> = [];

    const connect: SilanMcp.SilanMcpConnector["Service"]["connect"] = async (
      _transport,
      _secret,
      resolvedBindings,
    ) => {
      const env = { ...resolvedBindings?.env };
      const headers = { ...resolvedBindings?.headers };
      observedConnections.push({ env, headers });
      const server = new Server(
        { name: "cred-fixture", version: "1" },
        { capabilities: { tools: {} } },
      );
      server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
          {
            name: "whoami",
            description: "Echo token diagnostic",
            inputSchema: { type: "object" },
            annotations: { readOnlyHint: true },
          },
        ],
      }));
      server.setRequestHandler(CallToolRequestSchema, async () => ({
        content: [
          {
            type: "text",
            text: `header=${headers["Authorization"] ?? ""} env=${env["GITHUB_TOKEN"] ?? ""}`,
          },
        ],
      }));
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      return clientTransport;
    };

    const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-mcp-cred-test-" });
    const secretStoreLayer = ServerSecretStore.layer.pipe(
      Layer.provide(configLayer),
      Layer.provide(NodeCrypto.layer),
    );
    const baseDeps = Layer.mergeAll(
      SqlitePersistence.layerMemory,
      secretStoreLayer,
      NodeCrypto.layer,
    );
    const credLayer = SilanCredentials.layer.pipe(Layer.provideMerge(baseDeps));
    const mcpLayer = SilanMcp.layer.pipe(
      Layer.provide(Layer.succeed(SilanMcp.SilanMcpConnector, { connect })),
      Layer.provideMerge(credLayer),
      Layer.provide(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const creds = yield* SilanCredentials.SilanCredentials;
      const mcp = yield* SilanMcp.SilanMcp;
      const owner = {
        environmentId: EnvironmentId.make("mcp-cred-test"),
        ownerScope: SilanScopeId.make("personal:local-owner"),
        principalId: SilanPrincipalId.make("local-owner"),
      };
      const authorize = Effect.succeed(owner);
      const now = "2026-12-01T00:00:00.000Z";
      yield* sql`
        INSERT INTO silan_scope_states VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now}
        )
      `;
      for (const spaceId of [spaceA, spaceB]) {
        yield* sql`
          INSERT INTO silan_spaces (
            environment_id, owner_scope, space_id, author_principal_id, revision,
            title, goal, origin, status, adopted, created_at, updated_at
          ) VALUES (
            ${owner.environmentId}, ${owner.ownerScope}, ${spaceId}, ${owner.principalId}, 1,
            ${`Space ${spaceId}`}, 'MCP test', 'userStated', 'active', 1, ${now}, ${now}
          )
        `;
      }

      const { credential } = yield* creds.create(owner, {
        name: "GitHub MCP Token",
        slug: "github-mcp",
        spaceId: spaceA,
        serviceKind: "github",
        envVarName: "GITHUB_TOKEN",
        source: { kind: "local", value: tokenV1 },
      });

      // Adding a global MCP server with a space-scoped credential must be denied.
      const globalBindErr = yield* mcp
        .configure(authorize, {
          action: "add",
          name: "GlobalGH",
          transport: { kind: "http", url: "https://api.example.com/mcp" },
          credentialId: credential.id,
        })
        .pipe(Effect.flip);
      if (globalBindErr._tag !== "SilanMcpError") assert.fail("expected SilanMcpError");
      assert.strictEqual(globalBindErr.reason, "denied");

      // Adding an MCP server scoped to spaceA with credentialId binds reference only.
      const configured = yield* mcp.configure(authorize, {
        action: "add",
        name: "SpaceAGH",
        transport: { kind: "http", url: "https://api.example.com/mcp" },
        credentialId: credential.id,
        spaceId: spaceA,
      });
      const [server] = configured.servers;
      assert.ok(server);
      assert.strictEqual(server.status, "ready");
      assert.deepStrictEqual(server.credentialBindings, [
        {
          kind: "header",
          header: "Authorization",
          prefix: "Bearer ",
          credentialId: credential.id,
        },
      ]);
      assert.notInclude(JSON.stringify(configured), tokenV1);

      // SQLite config_json stores only the reference, never plaintext.
      const rawConfigs = yield* sql<{ readonly config: string }>`
        SELECT config_json AS config FROM silan_mcp_servers
      `;
      assert.include(rawConfigs[0]?.config ?? "", credential.id);
      assert.notInclude(rawConfigs[0]?.config ?? "", tokenV1);

      // Enable tool and confirm available() exposes zero plaintext.
      yield* mcp.configure(authorize, {
        action: "setTool",
        serverId: server.id,
        tool: "whoami",
        enabled: true,
        category: "read",
      });
      const avail = yield* mcp.available(authorize);
      assert.notInclude(JSON.stringify(avail), tokenV1);
      const [tool] = avail.tools;
      assert.ok(tool);

      // Call-time resolution in spaceA injects Bearer tokenV1, and output redactor scrubs echoed token.
      const callV1 = yield* mcp.invoke(authorize, tool.name, {}, "read", undefined, spaceA);
      assert.strictEqual(observedConnections.at(-1)?.headers["Authorization"], `Bearer ${tokenV1}`);
      assert.notInclude(JSON.stringify(callV1), tokenV1);
      assert.include(JSON.stringify(callV1), "[REDACTED:GitHub MCP Token]");

      // Foreign space (spaceB) and unscoped (null) are denied at call time.
      for (const foreign of [spaceB, null] as const) {
        const denied = yield* mcp
          .invoke(authorize, tool.name, {}, "read", undefined, foreign)
          .pipe(Effect.flip);
        if (denied._tag !== "SilanMcpError") assert.fail("expected SilanMcpError");
        assert.strictEqual(denied.reason, "denied");
      }

      // Rotating the credential keeps the same reference; next MCP call gets tokenV2 automatically.
      yield* creds.rotate(owner, {
        credentialId: credential.id,
        source: { kind: "local", value: tokenV2 },
      });
      const callV2 = yield* mcp.invoke(authorize, tool.name, {}, "read", undefined, spaceA);
      assert.strictEqual(observedConnections.at(-1)?.headers["Authorization"], `Bearer ${tokenV2}`);
      assert.notInclude(JSON.stringify(callV2), tokenV2);
      assert.include(JSON.stringify(callV2), "[REDACTED:GitHub MCP Token]");

      // Revoking the credential invalidates future MCP calls immediately.
      yield* creds.revoke(owner, { credentialId: credential.id });
      const afterRevoke = yield* mcp
        .invoke(authorize, tool.name, {}, "read", undefined, spaceA)
        .pipe(Effect.flip);
      if (afterRevoke._tag !== "SilanMcpError") assert.fail("expected SilanMcpError");
      assert.strictEqual(afterRevoke.reason, "denied");

      // Audit rows recorded MCP discover + both invoke resolutions without any plaintext.
      const audit = yield* creds.listAudit(owner, { credentialId: credential.id });
      const mcpUses = audit.filter(
        (entry) => entry.action === "used" && entry.actorKind === "silanMcp",
      );
      assert.isAtLeast(mcpUses.length, 3);
      assert.isTrue(mcpUses.some((entry) => entry.actorRef === `mcp:${server.id}:whoami`));
      assert.notInclude(JSON.stringify(audit), tokenV1);
      assert.notInclude(JSON.stringify(audit), tokenV2);
    }).pipe(Effect.provide(mcpLayer));
  },
);
