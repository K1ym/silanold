import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderInstanceId, type TextGeneratorConfig } from "@t3tools/contracts";
import type { SilanModelRequest } from "@t3tools/contracts/silan/protocol";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import * as ServerSettings from "../../serverSettings.ts";
import { SILAN_MODEL_CONNECT_TIMEOUT_MS } from "./ModelNetworkProxy.ts";
import { SILAN_MAX_OPEN_RETRY_BUDGET_MS } from "./OpenAIStream.ts";
import * as SilanModelDriver from "./SilanModelDriver.ts";

const instanceId = ProviderInstanceId.make("offline-fixture");
const config = {
  kind: "openaiCompatible",
  baseUrl: "https://offline.test/v1/",
  apiKey: "fixture-key",
  enabled: true,
} satisfies TextGeneratorConfig;
const request = {
  selection: { instanceId, model: "fixture-model" },
  messages: [{ role: "user", content: "你好" }],
} satisfies SilanModelRequest;

const driver = () =>
  SilanModelDriver.SilanModelDriver.pipe(
    Effect.flatMap((service) => service.binding),
    Effect.provide(
      SilanModelDriver.layer.pipe(
        Layer.provide(
          ServerSettings.layerTest({
            textGenerationModelSelection: request.selection,
            textGenerators: { [instanceId]: config },
          }),
        ),
        Layer.provide([NodeServices.layer, NodeCrypto.layer]),
      ),
    ),
  );

const makeNodeNetError = (message: string, code: string) => {
  const cause = Object.assign(new Error(`${code}: ${message}`), { code });
  return Object.assign(new TypeError("fetch failed"), { cause });
};

it.effect.each([
  {
    label: "ECONNREFUSED",
    error: () => makeNodeNetError("connect ECONNREFUSED 127.0.0.1:443", "ECONNREFUSED"),
  },
  {
    label: "ENOTFOUND",
    error: () => makeNodeNetError("getaddrinfo ENOTFOUND offline.test", "ENOTFOUND"),
  },
  {
    label: "EAI_AGAIN",
    error: () => makeNodeNetError("getaddrinfo EAI_AGAIN offline.test", "EAI_AGAIN"),
  },
  {
    label: "EHOSTUNREACH",
    error: () => makeNodeNetError("connect EHOSTUNREACH 203.0.113.1:443", "EHOSTUNREACH"),
  },
  {
    label: "ENETUNREACH",
    error: () => makeNodeNetError("connect ENETUNREACH 203.0.113.1:443", "ENETUNREACH"),
  },
  {
    label: "UND_ERR_CONNECT_TIMEOUT",
    error: () => makeNodeNetError("Connect Timeout Error", "UND_ERR_CONNECT_TIMEOUT"),
  },
] as const)(
  "fast-fails immediately with network_unreachable (0 retries, <= 10s) on $label",
  ({ error }) =>
    Effect.gen(function* () {
      const service = yield* driver();
      let calls = 0;
      const upstream: typeof fetch = async () => {
        calls += 1;
        throw error();
      };
      const startedAt = yield* Clock.currentTimeMillis;
      const failure = yield* service
        .stream(request)
        .pipe(Stream.runDrain, Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
      const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;

      expect(calls).toBe(1);
      expect(elapsedMs).toBeLessThanOrEqual(10_000);
      expect(failure.reason).toBe("network_unreachable");
      expect(SILAN_MODEL_CONNECT_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
      expect(SILAN_MAX_OPEN_RETRY_BUDGET_MS).toBeLessThanOrEqual(10_000);
    }),
);

it.effect(
  "caps generic 'fetch failed' to at most 1 retry and classifies as network_unreachable",
  () =>
    Effect.gen(function* () {
      const service = yield* driver();
      let calls = 0;
      const upstream: typeof fetch = async () => {
        calls += 1;
        throw new TypeError("fetch failed");
      };
      const startedAt = yield* Clock.currentTimeMillis;
      const failure = yield* service
        .stream(request)
        .pipe(Stream.runDrain, Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
      const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;

      expect(calls).toBe(2);
      expect(elapsedMs).toBeLessThanOrEqual(10_000);
      expect(failure.reason).toBe("network_unreachable");
    }),
);

it.effect.each([
  { status: 502, body: "dial tcp 127.0.0.1:7890: connect: connection refused", maxCalls: 1 },
  { status: 503, body: "lookup api.openai.com: no such host (ENOTFOUND)", maxCalls: 1 },
  { status: 503, body: "upstream network is unreachable (ENETUNREACH)", maxCalls: 2 },
] as const)(
  "classifies proxy $status unreachable responses as network_unreachable within <= 10s",
  ({ status, body, maxCalls }) =>
    Effect.gen(function* () {
      const service = yield* driver();
      let calls = 0;
      const upstream: typeof fetch = async () => {
        calls += 1;
        return new Response(body, { status, headers: { "content-type": "text/plain" } });
      };
      const startedAt = yield* Clock.currentTimeMillis;
      const failure = yield* service
        .stream(request)
        .pipe(Stream.runDrain, Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
      const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;

      expect(calls).toBeLessThanOrEqual(maxCalls);
      expect(elapsedMs).toBeLessThanOrEqual(10_000);
      expect(failure.reason).toBe("network_unreachable");
      expect(failure.status).toBe(status);
    }),
);

it.effect("stops retrying transient 503 once the 8s open retry budget is exhausted", () =>
  Effect.gen(function* () {
    const service = yield* driver();
    let calls = 0;
    const resolvers: Array<PromiseWithResolvers<Response>> = [];
    const upstream: typeof fetch = () => {
      calls += 1;
      const deferred = Promise.withResolvers<Response>();
      resolvers.push(deferred);
      return deferred.promise;
    };
    const startedAt = yield* Clock.currentTimeMillis;
    const fiber = yield* service
      .stream(request)
      .pipe(
        Stream.runDrain,
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.forkChild,
      );
    yield* Effect.yieldNow;
    expect(calls).toBe(1);
    // Simulate first attempt spending 9 seconds before returning a 503 (exceeds 8s retry budget).
    yield* TestClock.adjust("9 seconds");
    resolvers[0]!.resolve(new Response("Service Unavailable", { status: 503 }));
    const failure = yield* Fiber.join(fiber).pipe(Effect.flip);
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;

    expect(calls).toBe(1);
    expect(elapsedMs).toBeLessThanOrEqual(10_000);
    expect(failure.reason).toBe("transportError");
    expect(failure.status).toBe(503);
  }),
);
