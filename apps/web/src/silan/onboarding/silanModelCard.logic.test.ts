import { SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "../../i18n/messages";
import {
  SILAN_SAVED_MODELS_MAX,
  applySilanModelPreset,
  buildSilanModelPickerList,
  canReuseSavedSilanApiKey,
  createInitialSilanModelDraft,
  detectSilanModelPreset,
  formatEndpointDisplay,
  formatSilanModelSummary,
  inferSilanModelCapabilities,
  pickAutoDefaultSilanModel,
  recommendSilanChatModels,
  resolveSilanModelDraft,
  resolveSilanModelEndpointDisplay,
  sanitizeModelTestError,
  selectAllSilanModels,
  setDefaultSilanModel,
  silanRunBudgetMinutes,
  toggleSelectedSilanModel,
} from "./silanModelCard.logic";

const identityMessageResolver: MessageResolver = ((message: unknown) =>
  typeof message === "string" ? message : "Custom") as MessageResolver;

describe("Silan model preset detection and selection", () => {
  it("matches known endpoints ignoring case and trailing slashes", () => {
    expect(detectSilanModelPreset("https://api.openai.com/v1/")).toBe("openai");
    expect(detectSilanModelPreset("https://generativelanguage.googleapis.com/v1beta/openai/")).toBe(
      "gemini",
    );
    expect(detectSilanModelPreset("HTTPS://API.ANTHROPIC.COM/v1")).toBe("anthropic");
    expect(detectSilanModelPreset("https://api.anthropic.com")).toBe("anthropic");
    expect(detectSilanModelPreset("https://openrouter.ai/api/v1")).toBe("openrouter");
    expect(detectSilanModelPreset("http://localhost:11434/v1")).toBe("ollama");
    expect(detectSilanModelPreset("https://gateway.internal.example/v1")).toBe("custom");
  });

  it("switches suggested models and protocols across presets without clobbering custom model IDs", () => {
    const initial = createInitialSilanModelDraft(null);
    const anthropic = applySilanModelPreset({ ...initial, protocol: "responses" }, "anthropic");
    expect(anthropic).toMatchObject({
      preset: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-4-5",
      protocol: "anthropicMessages",
    });

    const backToOpenAI = applySilanModelPreset(anthropic, "openai");
    expect(backToOpenAI.protocol).toBe("chatCompletions");
    expect(backToOpenAI.model).toBe("gpt-6.2-sol");

    const gemini = applySilanModelPreset(anthropic, "gemini");
    expect(gemini.model).toBe("gemini-4-neon");
    expect(gemini.protocol).toBe("chatCompletions");

    const openrouter = applySilanModelPreset(gemini, "openrouter");
    expect(openrouter.model).toBe("openai/gpt-6.2-sol");

    const customized = applySilanModelPreset(
      { ...openrouter, model: "deepseek/deepseek-r1" },
      "openai",
    );
    expect(customized.model).toBe("deepseek/deepseek-r1");
    expect(customized.baseUrl).toBe("https://api.openai.com/v1");
  });
});

describe("resolveSilanModelDraft", () => {
  it("treats blank or preset-only cloud drafts as an empty exit door in onboarding", () => {
    const untouched = createInitialSilanModelDraft(null);
    expect(resolveSilanModelDraft(untouched, { savedModel: null, allowEmptyExit: true })).toEqual({
      kind: "empty",
    });

    const clickedAnthropic = applySilanModelPreset(untouched, "anthropic");
    expect(
      resolveSilanModelDraft(clickedAnthropic, { savedModel: null, allowEmptyExit: true }),
    ).toEqual({ kind: "empty" });
  });

  it("validates URL, model, cloud API keys, token limits, and timeout bounds", () => {
    const base = createInitialSilanModelDraft(null);
    expect(
      resolveSilanModelDraft(
        { ...base, baseUrl: "ftp://invalid", model: "gpt-5.4", keyDraft: "sk-test" },
        { savedModel: null, allowEmptyExit: true },
      ),
    ).toEqual({ kind: "invalid", error: "invalidBaseUrl" });

    expect(
      resolveSilanModelDraft(
        { ...base, model: "", keyDraft: "sk-test" },
        { savedModel: null, allowEmptyExit: true },
      ),
    ).toEqual({ kind: "invalid", error: "missingModel" });

    expect(
      resolveSilanModelDraft(
        { ...base, model: "gpt-4.1", keyDraft: "" },
        { savedModel: null, allowEmptyExit: true },
      ),
    ).toEqual({ kind: "invalid", error: "missingApiKey" });

    expect(
      resolveSilanModelDraft(
        { ...base, model: "gpt-5.4", keyDraft: "sk-test", contextWindow: "2" },
        { savedModel: null, allowEmptyExit: false },
      ),
    ).toEqual({ kind: "invalid", error: "invalidTokenLimits" });

    expect(
      resolveSilanModelDraft(
        {
          ...base,
          model: "gpt-5.4",
          keyDraft: "sk-test",
          firstOutputTimeoutSeconds: 5,
        },
        { savedModel: null, allowEmptyExit: false },
      ),
    ).toEqual({ kind: "invalid", error: "invalidTimeout" });
  });

  it("accepts keyless Ollama and encodes non-default timeout, effort across protocols, and key clearing", () => {
    const ollama = applySilanModelPreset(createInitialSilanModelDraft(null), "ollama");
    expect(resolveSilanModelDraft(ollama, { savedModel: null, allowEmptyExit: true })).toEqual({
      kind: "valid",
      value: {
        protocol: "chatCompletions",
        baseUrl: "http://localhost:11434/v1",
        model: "qwen3:8b",
      },
    });
    expect(
      resolveSilanModelDraft(
        { ...ollama, effort: "medium" },
        { savedModel: null, allowEmptyExit: false },
      ),
    ).toEqual({
      kind: "valid",
      value: {
        protocol: "chatCompletions",
        baseUrl: "http://localhost:11434/v1",
        model: "qwen3:8b",
        reasoningEffort: "medium",
      },
    });

    const saved = {
      protocol: "responses" as const,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.4",
      apiKey: "__T3_REDACTED_SECRET__",
      firstOutputTimeoutSeconds: SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS,
    };
    const configured = createInitialSilanModelDraft(saved);
    expect(
      resolveSilanModelDraft(
        {
          ...configured,
          effort: "high",
          firstOutputTimeoutSeconds: 300,
          clearKey: true,
          baseUrl: "https://gateway.internal.example/v1",
          preset: "custom",
        },
        { savedModel: saved, allowEmptyExit: false },
      ),
    ).toEqual({
      kind: "valid",
      value: {
        protocol: "responses",
        baseUrl: "https://gateway.internal.example/v1",
        model: "gpt-5.4",
        reasoningEffort: "high",
        firstOutputTimeoutSeconds: 300,
        apiKey: null,
      },
    });
  });
});

describe("Silan model display helpers", () => {
  it("formats spine summaries, redacts echoed API keys, and computes run budget minutes", () => {
    expect(
      formatSilanModelSummary(
        { preset: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5.4" },
        identityMessageResolver,
      ),
    ).toEqual({
      driverKind: "openai",
      providerLabel: "OpenAI",
      model: "gpt-5.4",
    });

    expect(
      formatSilanModelSummary(
        {
          preset: "custom",
          baseUrl: "https://llm.corp.internal:8443/v1",
          model: "qwen3-coder",
        },
        identityMessageResolver,
      ),
    ).toEqual({
      driverKind: null,
      providerLabel: "llm.corp.internal:8443",
      model: "qwen3-coder",
    });

    expect(
      sanitizeModelTestError("401 Invalid key sk-secret-123456 provided", "sk-secret-123456"),
    ).toBe("401 Invalid key •••• provided");

    expect(silanRunBudgetMinutes(180)).toBeGreaterThanOrEqual(3);
  });

  it("infers vision and thinking capabilities and manages multi-model picker state", () => {
    expect(inferSilanModelCapabilities("openai/gpt-6.2-sol")).toEqual({
      vision: true,
      thinking: true,
    });
    expect(inferSilanModelCapabilities("gemini-4-neon")).toEqual({
      vision: true,
      thinking: true,
    });
    expect(inferSilanModelCapabilities("claude-sonnet-5-5")).toEqual({
      vision: true,
      thinking: true,
    });
    expect(inferSilanModelCapabilities("claude-haiku-5-5")).toEqual({
      vision: true,
      thinking: true,
    });
    expect(inferSilanModelCapabilities("claude-haiku-4-5")).toEqual({
      vision: true,
      thinking: false,
    });
    expect(inferSilanModelCapabilities("google/gemini-2.5-pro")).toEqual({
      vision: true,
      thinking: true,
    });
    expect(inferSilanModelCapabilities("openai/gpt-4o")).toEqual({
      vision: true,
      thinking: false,
    });
    expect(inferSilanModelCapabilities("deepseek/deepseek-r1")).toEqual({
      vision: false,
      thinking: true,
    });
    expect(inferSilanModelCapabilities("deepseek-chat")).toEqual({
      vision: false,
      thinking: false,
    });
    expect(inferSilanModelCapabilities("claude-sonnet-4-5")).toEqual({
      vision: true,
      thinking: true,
    });
    expect(inferSilanModelCapabilities("claude-3-7-sonnet-20250219")).toEqual({
      vision: true,
      thinking: true,
    });
    expect(inferSilanModelCapabilities("grok-3")).toEqual({
      vision: false,
      thinking: false,
    });
    expect(inferSilanModelCapabilities("grok-4")).toEqual({
      vision: true,
      thinking: true,
    });

    expect(
      buildSilanModelPickerList({
        fetchedModels: ["anthropic/claude-sonnet-4", "openai/gpt-5.4", "google/gemini-2.5-pro"],
        selectedModels: ["openai/gpt-5.4", "google/gemini-2.5-pro"],
        defaultModel: "google/gemini-2.5-pro",
      }),
    ).toEqual(["google/gemini-2.5-pro", "openai/gpt-5.4", "anthropic/claude-sonnet-4"]);

    const toggledOff = toggleSelectedSilanModel(
      ["google/gemini-2.5-pro", "openai/gpt-5.4"],
      "google/gemini-2.5-pro",
      "google/gemini-2.5-pro",
    );
    expect(toggledOff).toEqual({
      selectedModels: ["openai/gpt-5.4"],
      defaultModel: "openai/gpt-5.4",
    });

    const importedAll = selectAllSilanModels(
      ["anthropic/claude-sonnet-4", "openai/gpt-5.4"],
      "openai/gpt-5.4",
    );
    expect(importedAll).toEqual({
      selectedModels: ["anthropic/claude-sonnet-4", "openai/gpt-5.4"],
      defaultModel: "openai/gpt-5.4",
    });

    expect(setDefaultSilanModel(["openai/gpt-5.4"], "google/gemini-2.5-pro")).toEqual({
      selectedModels: ["google/gemini-2.5-pro", "openai/gpt-5.4"],
      defaultModel: "google/gemini-2.5-pro",
    });

    // Multi-model write encoding, 64-model cap, and saved-key reuse check.
    const manyModels = Array.from(
      { length: SILAN_SAVED_MODELS_MAX + 5 },
      (_, index) => `model-${index}`,
    );
    const capped = selectAllSilanModels(manyModels, "model-0");
    expect(capped.selectedModels).toHaveLength(SILAN_SAVED_MODELS_MAX);

    const savedMulti = {
      protocol: "chatCompletions" as const,
      baseUrl: "https://openrouter.ai/api/v1",
      model: "google/gemini-2.5-pro",
      models: ["google/gemini-2.5-pro", "openai/gpt-5.4"],
      apiKey: "__T3_REDACTED_SECRET__",
    };
    const multiDraft = createInitialSilanModelDraft(savedMulti);
    expect(multiDraft.models).toEqual(["google/gemini-2.5-pro", "openai/gpt-5.4"]);
    expect(
      resolveSilanModelDraft(multiDraft, { savedModel: savedMulti, allowEmptyExit: false }),
    ).toEqual({
      kind: "valid",
      value: {
        protocol: "chatCompletions",
        baseUrl: "https://openrouter.ai/api/v1",
        model: "google/gemini-2.5-pro",
        models: ["google/gemini-2.5-pro", "openai/gpt-5.4"],
      },
    });
    expect(canReuseSavedSilanApiKey(savedMulti, "https://openrouter.ai/api/v1/", false)).toBe(true);
    expect(canReuseSavedSilanApiKey(savedMulti, "https://api.openai.com/v1", false)).toBe(false);
    expect(canReuseSavedSilanApiKey(savedMulti, "https://openrouter.ai/api/v1", true)).toBe(false);

    expect(
      pickAutoDefaultSilanModel(
        ["text-embedding-3-large", "whisper-1", "gpt-5.4", "gpt-6.2-sol", "gpt-4o"],
        "openai",
        "",
      ),
    ).toBe("gpt-6.2-sol");
    expect(
      pickAutoDefaultSilanModel(["text-embedding-3-small", "gemini-4-hydrogen"], "custom", ""),
    ).toBe("gemini-4-hydrogen");
    expect(
      pickAutoDefaultSilanModel(
        ["gpt-6.2-sol", "claude-sonnet-5-5"],
        "openai",
        "claude-sonnet-5-5",
      ),
    ).toBe("claude-sonnet-5-5");
    const longCustomList = Array.from({ length: 40 }, (_, index) => `vendor/model-${index}`);
    expect(pickAutoDefaultSilanModel(longCustomList, "custom", "")).toBe("");
    expect(
      recommendSilanChatModels(
        [
          "text-embedding-3-large",
          "openai/gpt-4o",
          "anthropic/claude-sonnet-5-5",
          "openai/gpt-6.2-sol",
          "google/gemini-4-neon",
          "anthropic/claude-opus-5-5",
        ],
        "openrouter",
      ),
    ).toEqual(["openai/gpt-6.2-sol", "anthropic/claude-sonnet-5-5", "google/gemini-4-neon"]);
    expect(
      buildSilanModelPickerList({
        fetchedModels: ["a", "b", "c", "d", "e"],
        selectedModels: ["a"],
        defaultModel: "a",
        recommendedModels: ["e", "d", "c", "b"],
      }),
    ).toEqual(["e", "d", "c", "a", "b"]);

    expect(formatEndpointDisplay("https://api.anecumen.com/v1")).toBe("api.anecumen.com");
    expect(formatEndpointDisplay("https://api.openai.com/v1", true)).toBe("api.openai.com/v1");
  });
});

describe("resolveSilanModelEndpointDisplay", () => {
  it.each([
    ["https://api.openai.com/v1", { providerLabel: "OpenAI", host: null }],
    ["https://api.anthropic.com", { providerLabel: "Anthropic", host: null }],
    ["http://localhost:11434/v1", { providerLabel: "Ollama", host: null }],
    ["http://127.0.0.1:18082/v1", { providerLabel: null, host: "127.0.0.1:18082" }],
    ["", { providerLabel: null, host: null }],
  ])("shows %j as %j", (baseUrl, expected) => {
    expect(resolveSilanModelEndpointDisplay(baseUrl)).toEqual(expected);
  });
});

