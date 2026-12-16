import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildLocalEngineModelWrite,
  INLINE_FIRST_RUN_PRESETS,
  isEmbeddingOrNonChatModelId,
  isLoopbackBrowserLocation,
  LOCAL_ENGINE_PROBE_TIMEOUT_MS,
  parseOpenAiCompatibleModelsPayload,
  probeLocalOpenAiEngines,
  resolveFirstRunCardMode,
  shouldProbeLocalEngines,
  type DetectedLocalEngine,
} from "./silanFirstRunInlineCard.logic";

describe("silanFirstRunInlineCard.logic", () => {
  it("filters out embedding and non-chat models while keeping local chat models", () => {
    expect(isEmbeddingOrNonChatModelId("nomic-embed-text:latest")).toBe(true);
    expect(isEmbeddingOrNonChatModelId("mxbai-embed-large")).toBe(true);
    expect(isEmbeddingOrNonChatModelId("bge-m3:latest")).toBe(true);
    expect(isEmbeddingOrNonChatModelId("BAAI/bge-large-en-v1.5")).toBe(true);
    expect(isEmbeddingOrNonChatModelId("text-embedding-3-small")).toBe(true);
    expect(isEmbeddingOrNonChatModelId("all-minilm:l6-v2")).toBe(true);
    expect(isEmbeddingOrNonChatModelId("jina-reranker-v2")).toBe(true);
    expect(isEmbeddingOrNonChatModelId("whisper-large-v3")).toBe(true);
    expect(isEmbeddingOrNonChatModelId("   ")).toBe(true);

    expect(isEmbeddingOrNonChatModelId("qwen3:8b")).toBe(false);
    expect(isEmbeddingOrNonChatModelId("llama3.3:70b")).toBe(false);
    expect(isEmbeddingOrNonChatModelId("deepseek-r1:14b")).toBe(false);
    expect(isEmbeddingOrNonChatModelId("lmstudio-community/Meta-Llama-3.1-8B-Instruct-GGUF")).toBe(
      false,
    );
  });

  it("parses OpenAI-compatible /v1/models payloads, dedupes, and ignores malformed data", () => {
    expect(
      parseOpenAiCompatibleModelsPayload({
        data: [
          { id: "nomic-embed-text:latest" },
          { id: "  qwen3:8b  " },
          { id: "bge-m3" },
          { id: "qwen3:8b" },
          { id: "llama3.3:latest" },
          { id: 42 },
          null,
        ],
      }),
    ).toEqual(["qwen3:8b", "llama3.3:latest"]);

    expect(parseOpenAiCompatibleModelsPayload(null)).toEqual([]);
    expect(parseOpenAiCompatibleModelsPayload({})).toEqual([]);
    expect(parseOpenAiCompatibleModelsPayload({ data: "not-an-array" })).toEqual([]);
  });

  it("gates local loopback probing to unconfigured local environments", () => {
    expect(isLoopbackBrowserLocation({ protocol: "http:", hostname: "localhost" }, false)).toBe(
      true,
    );
    expect(isLoopbackBrowserLocation({ protocol: "http:", hostname: "127.0.0.1" }, false)).toBe(
      true,
    );
    expect(isLoopbackBrowserLocation({ protocol: "https:", hostname: "app.silan.io" }, false)).toBe(
      false,
    );
    expect(isLoopbackBrowserLocation({ protocol: "https:", hostname: "app.silan.io" }, true)).toBe(
      true,
    );

    expect(
      shouldProbeLocalEngines({
        modelConfigured: false,
        isLocalEnvironment: true,
        isLoopbackOrigin: true,
      }),
    ).toBe(true);
    expect(
      shouldProbeLocalEngines({
        modelConfigured: true,
        isLocalEnvironment: true,
        isLoopbackOrigin: true,
      }),
    ).toBe(false);
    expect(
      shouldProbeLocalEngines({
        modelConfigured: false,
        isLocalEnvironment: false,
        isLoopbackOrigin: true,
      }),
    ).toBe(false);
    expect(
      shouldProbeLocalEngines({
        modelConfigured: false,
        isLocalEnvironment: true,
        isLoopbackOrigin: false,
      }),
    ).toBe(false);
  });

  it("probes Ollama and LM Studio silently, skips embedding-only results, and preserves priority order", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "http://127.0.0.1:11434/v1/models") {
        return new Response(
          JSON.stringify({
            data: [{ id: "nomic-embed-text:latest" }, { id: "qwen3:8b" }, { id: "gemma3:12b" }],
          }),
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:1234/v1/models") {
        return new Response(
          JSON.stringify({
            data: [{ id: "lmstudio-community/Qwen2.5-7B-Instruct-GGUF" }],
          }),
          { status: 200 },
        );
      }
      throw new Error("unexpected url");
    });

    const detected = await probeLocalOpenAiEngines({ fetchFn: fetchMock });
    expect(detected).toEqual([
      {
        engineLabel: "Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        modelId: "qwen3:8b",
        models: ["qwen3:8b", "gemma3:12b"],
      },
      {
        engineLabel: "LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
        modelId: "lmstudio-community/Qwen2.5-7B-Instruct-GGUF",
        models: ["lmstudio-community/Qwen2.5-7B-Instruct-GGUF"],
      },
    ]);
  });

  it("falls back cleanly to LM Studio when Ollama fails or only serves embeddings", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "http://127.0.0.1:11434/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "bge-m3:latest" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [{ id: "deepseek-r1:8b" }] }), { status: 200 });
    });

    const detected = await probeLocalOpenAiEngines({ fetchFn: fetchMock });
    expect(detected).toEqual([
      {
        engineLabel: "LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
        modelId: "deepseek-r1:8b",
        models: ["deepseek-r1:8b"],
      },
    ]);
  });

  it("returns empty silently when endpoints fail, reject, or time out", async () => {
    const failingFetch = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await probeLocalOpenAiEngines({ fetchFn: failingFetch })).toEqual([]);

    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const hangingFetch = vi.fn<typeof fetch>(
        (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal) {
              signals.push(signal);
              signal.addEventListener(
                "abort",
                () => reject(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            }
          }),
      );

      const pending = probeLocalOpenAiEngines({
        fetchFn: hangingFetch,
        timeoutMs: LOCAL_ENGINE_PROBE_TIMEOUT_MS,
      });
      await vi.advanceTimersByTimeAsync(LOCAL_ENGINE_PROBE_TIMEOUT_MS);
      expect(await pending).toEqual([]);
      expect(signals.length).toBe(2);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds a schema-valid keyless model write payload for a detected local engine", () => {
    const single: DetectedLocalEngine = {
      engineLabel: "Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      modelId: "qwen3:8b",
      models: ["qwen3:8b"],
    };
    expect(buildLocalEngineModelWrite(single)).toEqual({
      protocol: "chatCompletions",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen3:8b",
      apiKey: null,
    });

    const multi: DetectedLocalEngine = {
      engineLabel: "LM Studio",
      baseUrl: "http://127.0.0.1:1234/v1",
      modelId: "llama3.3:8b",
      models: ["llama3.3:8b", "qwen3:14b"],
    };
    expect(buildLocalEngineModelWrite(multi)).toEqual({
      protocol: "chatCompletions",
      baseUrl: "http://127.0.0.1:1234/v1",
      model: "llama3.3:8b",
      models: ["llama3.3:8b", "qwen3:14b"],
      apiKey: null,
    });
  });

  it("exposes compact presets starting with OpenAI and Anthropic and switches card modes cleanly", () => {
    expect(INLINE_FIRST_RUN_PRESETS.map((preset) => preset.id)).toEqual([
      "openai",
      "anthropic",
      "gemini",
      "openrouter",
      "ollama",
      "custom",
    ]);

    const engine: DetectedLocalEngine = {
      engineLabel: "Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      modelId: "qwen3:8b",
      models: ["qwen3:8b"],
    };
    expect(resolveFirstRunCardMode({ detectedEngines: [engine], keyFormForcedOpen: false })).toBe(
      "local-engine",
    );
    expect(resolveFirstRunCardMode({ detectedEngines: [engine], keyFormForcedOpen: true })).toBe(
      "key-form",
    );
    expect(resolveFirstRunCardMode({ detectedEngines: [], keyFormForcedOpen: false })).toBe(
      "key-form",
    );
  });
});
