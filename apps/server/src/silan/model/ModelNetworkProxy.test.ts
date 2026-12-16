import { assert, describe, it } from "@effect/vitest";
import type * as Undici from "undici";

import {
  createModelProxyDispatcher,
  createProxyAwareFetch,
  isLoopbackHost,
  matchesNoProxy,
  resolveModelProxyForTarget,
} from "./ModelNetworkProxy.ts";

describe("ModelNetworkProxy", () => {
  it("prefers settings.networkProxyUrl over environment variables and falls back to HTTPS_PROXY/HTTP_PROXY", () => {
    const env = {
      HTTPS_PROXY: "http://env-https.local:8080",
      HTTP_PROXY: "http://env-http.local:8080",
    };

    assert.deepEqual(
      resolveModelProxyForTarget(
        "https://api.openai.com/v1/responses",
        { networkProxyUrl: "http://127.0.0.1:7890", networkNoProxy: "127.0.0.1,localhost" },
        env,
      ),
      { proxyUrl: "http://127.0.0.1:7890", source: "settings" },
    );

    assert.deepEqual(
      resolveModelProxyForTarget(
        "https://api.anthropic.com/v1/messages",
        { networkProxyUrl: "socks5://127.0.0.1:1080" },
        env,
      ),
      { proxyUrl: "socks5://127.0.0.1:1080", source: "settings" },
    );

    assert.deepEqual(
      resolveModelProxyForTarget("https://api.openai.com/v1/chat/completions", {}, env),
      { proxyUrl: "http://env-https.local:8080", source: "env" },
    );

    assert.deepEqual(
      resolveModelProxyForTarget("http://gateway.example.com/v1/chat/completions", {}, env),
      { proxyUrl: "http://env-http.local:8080", source: "env" },
    );

    assert.deepEqual(resolveModelProxyForTarget("https://api.openai.com/v1/responses", {}, {}), {
      proxyUrl: null,
      source: "none",
    });
  });

  it("always bypasses loopback hosts (Ollama / LM Studio) and honors networkNoProxy rules", () => {
    const settings = {
      networkProxyUrl: "http://127.0.0.1:7890",
      networkNoProxy: "127.0.0.1,localhost,*.internal.corp,192.168.1.50:11434",
    };

    for (const localUrl of [
      "http://127.0.0.1:11434/v1/chat/completions",
      "http://localhost:11434/v1/chat/completions",
      "http://[::1]:1234/v1/chat/completions",
      "http://api.localhost:8000/v1/models",
    ]) {
      assert.deepEqual(
        resolveModelProxyForTarget(localUrl, settings, {}),
        { proxyUrl: null, source: "bypassed" },
        `expected loopback bypass for ${localUrl}`,
      );
    }

    assert.deepEqual(
      resolveModelProxyForTarget("https://llm.internal.corp/v1/chat/completions", settings, {}),
      { proxyUrl: null, source: "bypassed" },
    );
    assert.deepEqual(
      resolveModelProxyForTarget("http://192.168.1.50:11434/v1/chat/completions", settings, {}),
      { proxyUrl: null, source: "bypassed" },
    );
    assert.deepEqual(
      resolveModelProxyForTarget("http://192.168.1.50:9999/v1/chat/completions", settings, {}),
      { proxyUrl: "http://127.0.0.1:7890", source: "settings" },
    );
    assert.equal(isLoopbackHost("127.0.0.2"), true);
    assert.equal(isLoopbackHost("api.openai.com"), false);
    assert.equal(matchesNoProxy(new URL("https://sub.example.com"), ".example.com"), true);
  });

  it("routes external requests through the proxy dispatcher while sending loopback directly to base fetch", async () => {
    const calls: Array<{
      readonly mode: "direct" | "proxy";
      readonly url: string;
      readonly proxyUrl?: string | undefined;
    }> = [];
    const baseFetch: typeof fetch = async (input) => {
      calls.push({ mode: "direct", url: String(input) });
      return new Response("direct", { status: 200 });
    };
    const fakeDispatchers = new Map<string, Undici.Dispatcher>();
    const proxiedFetch = createProxyAwareFetch(
      baseFetch,
      { networkProxyUrl: "http://127.0.0.1:7890", networkNoProxy: "127.0.0.1,localhost" },
      {
        env: {},
        getDispatcher: (proxyUrl) => {
          const fake = { proxyUrl } as unknown as Undici.Dispatcher;
          fakeDispatchers.set(proxyUrl, fake);
          return fake;
        },
        undiciFetch: async (input, init) => {
          const dispatcher = init?.dispatcher as unknown as
            | { readonly proxyUrl?: string }
            | undefined;
          calls.push({ mode: "proxy", url: String(input), proxyUrl: dispatcher?.proxyUrl });
          return new Response("proxied", { status: 200 });
        },
      },
    );

    const externalRes = await proxiedFetch("https://api.openai.com/v1/responses");
    assert.equal(await externalRes.text(), "proxied");

    const localRes = await proxiedFetch("http://127.0.0.1:11434/v1/chat/completions");
    assert.equal(await localRes.text(), "direct");

    assert.deepEqual(calls, [
      {
        mode: "proxy",
        url: "https://api.openai.com/v1/responses",
        proxyUrl: "http://127.0.0.1:7890",
      },
      { mode: "direct", url: "http://127.0.0.1:11434/v1/chat/completions" },
    ]);
  });

  it("constructs Undici ProxyAgent for http/https and Socks5ProxyAgent for socks5", async () => {
    const httpAgent = createModelProxyDispatcher("http://127.0.0.1:7890");
    assert.equal(httpAgent.constructor.name, "ProxyAgent");
    await httpAgent.close();

    const socksAgent = createModelProxyDispatcher("socks5://127.0.0.1:1080");
    assert.equal(socksAgent.constructor.name, "Socks5ProxyAgent");
    await socksAgent.close();
  });
});
