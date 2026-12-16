import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type { SilanModelRequest, SilanModelStreamEvent } from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import type { AuthenticatedSession } from "../../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as Silan from "../../layer.ts";
import { SilanModelDriver, type SilanModelBinding } from "../../model/SilanModelDriver.ts";
import * as SilanService from "../../runtime/SilanService.ts";
const environmentId = EnvironmentId.make("silan-light-group-env");
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("light-group-owner-session"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const identityLayer = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});

const registerOwner = Effect.gen(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...owner,
    scopes: [...owner.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { days: 7 }),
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

function makeTestLayer(modelBinding: SilanModelBinding) {
  const base = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    identityLayer,
    NodeServices.layer,
    NodeCrypto.layer,
  );
  const auth = AuthSessions.layer.pipe(Layer.provide(base));
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed(modelBinding),
  });
  return Silan.layerServices.pipe(
    Layer.provide(modelLayer),
    Layer.provideMerge(Layer.mergeAll(base, auth)),
  );
}

const makeTextStream = (text: string): Stream.Stream<SilanModelStreamEvent, never> =>
  Stream.fromIterable<SilanModelStreamEvent>([
    { type: "responseStarted", model: "test-model" },
    { type: "textDelta", text },
    { type: "completed", finishReason: "stop" },
  ]);

const promptTextOf = (req: SilanModelRequest): string =>
  req.messages
    .map((m) => ("content" in m && typeof m.content === "string" ? m.content : ""))
    .join("\n");

it.effect("answers a group mention without a CLI and replays without a second model call", () => {
  let calls = 0;
  return Effect.gen(function* () {
    yield* registerOwner;
    const silan = yield* SilanService.SilanService;
    const bot = (yield* silan.mutateBot(owner, {
      commandId: CommandId.make("light-create"),
      change: {
        action: "create",
        name: "Luna",
        summary: "Research analyst",
        tenancy: "permanent",
        defaultRunner: { kind: "silanModel" },
      },
    })).bot;
    const group = (yield* silan.mutateBotGroup(owner, {
      commandId: CommandId.make("light-group"),
      change: {
        action: "create",
        title: "Research",
        members: [{ botId: bot.id, role: "helper" }],
      },
    })).group;
    const ready = yield* Deferred.make<void>();
    const completed = yield* Deferred.make<void>();
    yield* silan.subscribe(owner, { includeBots: true }).pipe(
      Stream.runForEach((event) =>
        event.type === "snapshot"
          ? Deferred.succeed(ready, undefined).pipe(Effect.asVoid)
          : event.type === "botsChanged"
            ? Deferred.succeed(completed, undefined).pipe(Effect.asVoid)
            : Effect.void,
      ),
      Effect.forkScoped,
    );
    yield* Deferred.await(ready);
    const request = {
      commandId: CommandId.make("light-mention"),
      groupId: group.id,
      botId: bot.id,
      initialMessage: "@Luna list the limits",
    };
    const launched = yield* silan.launchBotThread(owner, request);
    yield* Deferred.await(completed);
    expect((yield* silan.launchBotThread(owner, request)).threadId).toBe(launched.threadId);
    expect(calls).toBe(1);
    const roster = yield* silan.getBotRoster(owner, {});
    expect(roster.threadAssignments.find((a) => a.threadId === launched.threadId)).toMatchObject({
      projectId: null,
      effectiveAccess: "readOnly",
      groupReply: "One limit",
      groupPrompt: request.initialMessage,
    });
  }).pipe(
    Effect.provide(
      makeTestLayer({
        selection: { instanceId: ProviderInstanceId.make("silan-model"), model: "test-model" },
        stream: (request) => {
          calls += 1;
          expect(request.tools).toEqual([]);
          expect(request.messages).toHaveLength(1);
          expect(promptTextOf(request)).toContain("@Luna list the limits");
          expect(promptTextOf(request)).toContain("Research analyst");
          return makeTextStream("One limit");
        },
      }),
    ),
  );
});
