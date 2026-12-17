import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanModelRequest, SilanModelStreamEvent } from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { estimateSilanInput } from "../context/SilanContext.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "./SilanRuntime.ts";
import * as SilanService from "./SilanService.ts";

const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-lightweight-turn"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const selection = {
  instanceId: ProviderInstanceId.make("silan-lightweight-turn"),
  model: "test-model",
};
const reply = (text: string) =>
  Stream.fromIterable<SilanModelStreamEvent>([
    { type: "responseStarted", model: selection.model },
    { type: "textDelta", text },
    { type: "completed", finishReason: "stop" },
  ]);

const makeLayer = (requests: Array<SilanModelRequest>) => {
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-lightweight-" });
  const secretStoreLayer = ServerSecretStore.layer.pipe(
    Layer.provide(configLayer),
    Layer.provide(NodeCrypto.layer),
  );
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({
      selection,
      stream: (request: SilanModelRequest) => {
        requests.push(request);
        return reply("好的。");
      },
    }),
  });
  const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("silan-lightweight-turn-test")),
  });
  return Silan.layerServices.pipe(
    Layer.provide(modelLayer),
    Layer.provideMerge(secretStoreLayer),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(NodeServices.layer),
  );
};

const registerOwner = Effect.fn("SilanLightweightTurnTest.registerOwner")(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...owner,
    scopes: [...owner.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { days: 1 }),
    client: {
      label: null,
      ipAddress: null,
      userAgent: null,
      deviceType: "desktop",
      os: null,
      browser: null,
    },
  });
});

const toolNames = (request: SilanModelRequest | undefined) =>
  (request?.tools ?? []).map((tool) => tool.name);

// SILAN-007: a bare "好的" in a space with credentials must not pull ambient
// work/credential schemas into the prompt; a real task turn in the same
// conversation still auto-mounts them.
it.effect("the runner mounts only core + discovery tools on a bare confirmation turn", () => {
  const requests: Array<SilanModelRequest> = [];
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    const space = (yield* service.mutateSpace(owner, {
      commandId: CommandId.make("lightweight-space"),
      change: { action: "create", title: "Launch", goal: "Ship the launch" },
    })).space.id;
    yield* service.createCredential(owner, {
      name: "GitHub",
      slug: "github",
      spaceId: null,
      serviceKind: "github",
      envVarName: "GITHUB_TOKEN",
      source: { kind: "local", value: "lightweight-turn-fixture-value" },
    });
    const conversationId = SilanConversationId.make("conv-lightweight-turn");
    yield* service.createConversation(owner, {
      commandId: CommandId.make("lightweight-create"),
      conversationId,
      spaceId: space,
      initialMessage: { content: "好的，谢谢！", runRequest: { materials: [] } },
    });
    yield* runtime.drain("foreground");
    yield* service.appendUserMessage(owner, {
      commandId: CommandId.make("lightweight-task"),
      conversationId,
      expectedRevision: (yield* service.getConversation(owner, { conversationId })).conversation
        .revision,
      content: "看看这个空间接下来该推进什么",
      runRequest: { materials: [] },
    });
    yield* runtime.drain("foreground");

    assert.equal(requests.length, 2);
    const casual = toolNames(requests[0]);
    const task = toolNames(requests[1]);
    assert.include(casual, "discoverSilanTools");
    for (const name of ["proposeWork", "listCredentials", "requestCredential"]) {
      assert.notInclude(casual, name);
      assert.include(task, name);
    }
    const casualTokens = estimateSilanInput([], requests[0]!.tools);
    const taskTokens = estimateSilanInput([], requests[1]!.tools);
    assert.isBelow(casualTokens, taskTokens);
    // P0 #4 (SILAN-006 / 007 / NEW-04): bare confirmation "好的，谢谢！" in a populated
    // space must stay strictly under 2,000 estimated input tokens (was 5,038).
    const casualTotalTokens = estimateSilanInput(requests[0]!.messages, requests[0]!.tools);
    const taskTotalTokens = estimateSilanInput(requests[1]!.messages, requests[1]!.tools);
    assert.isBelow(casualTotalTokens, 2_000);
    assert.isBelow(casualTotalTokens, taskTotalTokens);
  }).pipe(Effect.provide(makeLayer(requests)));
});

it.effect(
  "keeps bare '好的，谢谢' under 2,000 total tokens even with populated memories, notes, and recent turns",
  () => {
    const requests: Array<SilanModelRequest> = [];
    return Effect.gen(function* () {
      yield* registerOwner();
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const space = (yield* service.mutateSpace(owner, {
        commandId: CommandId.make("populated-space"),
        change: {
          action: "create",
          title: "Alpha Engineering",
          goal: "Ship release v1.3.2 with strict cost and reliability gates",
        },
      })).space.id;
      for (let i = 0; i < 6; i += 1) {
        yield* service.mutateMemoryEntry(owner, {
          commandId: CommandId.make(`mem-${i}`),
          change: {
            action: "record",
            scope: { kind: "global" },
            kind: "fact",
            body: `偏好记录 ${i + 1}：每周三打羽毛球，周五大概率加班，习惯喝无糖美式，使用 TypeScript 与 Effect。`,
          },
        });
      }
      yield* service.createCredential(owner, {
        name: "GitHub Token",
        slug: "github-pop",
        spaceId: null,
        serviceKind: "github",
        envVarName: "GITHUB_TOKEN",
        source: { kind: "local", value: "populated-fixture-secret" },
      });
      const conversationId = SilanConversationId.make("conv-populated-lightweight");
      yield* service.createConversation(owner, {
        commandId: CommandId.make("pop-turn-1"),
        conversationId,
        spaceId: space,
        initialMessage: {
          content: "帮我整理一下这个项目的发布清单和风险项",
          runRequest: { materials: [] },
        },
      });
      yield* runtime.drain("foreground");
      yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("pop-turn-2"),
        conversationId,
        expectedRevision: (yield* service.getConversation(owner, { conversationId })).conversation
          .revision,
        content: "好的，谢谢",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");

      assert.equal(requests.length, 2);
      const lightweightPromptTokens = estimateSilanInput(requests[1]!.messages, requests[1]!.tools);
      assert.isBelow(lightweightPromptTokens, 2_000);
    }).pipe(Effect.provide(makeLayer(requests)));
  },
);

it.effect("bounds repeated tool-discovery loops to at most 3 internal steps per turn", () => {
  const requests: Array<SilanModelRequest> = [];
  const toolLayer = (() => {
    const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-discover-cap-" });
    const secretStoreLayer = ServerSecretStore.layer.pipe(
      Layer.provide(configLayer),
      Layer.provide(NodeCrypto.layer),
    );
    const modelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection,
        stream: (request: SilanModelRequest) => {
          requests.push(request);
          if (!request.tools || requests.length > 6) {
            return reply("已停止重复发现工具。");
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: selection.model },
            {
              type: "toolCallCompleted",
              index: 0,
              toolCallId: `discover-${requests.length}`,
              toolName: "discoverSilanTools",
              arguments: { query: `work-${requests.length}` },
            },
            { type: "completed", finishReason: "tool_calls" },
          ]);
        },
      }),
    });
    const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("silan-discover-cap-test")),
    });
    return Silan.layerServices.pipe(
      Layer.provide(modelLayer),
      Layer.provideMerge(secretStoreLayer),
      Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(NodeServices.layer),
    );
  })();
  return Effect.gen(function* () {
    yield* registerOwner();
    const service = yield* SilanService.SilanService;
    const runtime = yield* SilanRuntime;
    yield* service.createConversation(owner, {
      commandId: CommandId.make("discover-cap-create"),
      conversationId: SilanConversationId.make("conv-discover-cap"),
      initialMessage: {
        content: "帮我看看有哪些工具可以做文件操作",
        runRequest: { materials: [] },
      },
    });
    yield* runtime.drain("foreground");
    // Discovery budget caps at 2 allowed calls; 3rd trips discoveryLimit and disables tools for final reply.
    assert.isAtMost(requests.length, 4);
    const last = requests.at(-1)!;
    assert.isUndefined(last.tools);
    const lastToolOutput = last.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "";
    assert.include(lastToolOutput, '"error":"discoveryLimit"');
  }).pipe(Effect.provide(toolLayer));
});
