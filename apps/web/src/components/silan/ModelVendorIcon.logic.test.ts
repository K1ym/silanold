import { describe, expect, it } from "vite-plus/test";

import { resolveModelVendorIcon, type ModelVendorIconId } from "./ModelVendorIcon";

describe("resolveModelVendorIcon", () => {
  it.each<readonly [string, ModelVendorIconId | null]>([
    // OpenAI
    ["gpt-6.2-sol", "openai"],
    ["gpt-6-mini", "openai"],
    ["gpt-5.4", "openai"],
    ["o3-mini", "openai"],
    ["openai/custom-finetune", "openai"],
    // Anthropic / Claude
    ["claude-opus-4-6", "anthropic"],
    ["claude-sonnet-4-6", "anthropic"],
    ["anthropic/claude-haiku-4-5", "anthropic"],
    // Google / Gemini
    ["gemini-2.5-pro", "gemini"],
    ["gemini-4-hydrogen", "gemini"],
    ["google/gemini-3-flash", "gemini"],
    // DeepSeek
    ["deepseek-r1", "deepseek"],
    ["deepseek-chat", "deepseek"],
    ["deepseek/deepseek-v3.2", "deepseek"],
    // Qwen / Alibaba
    ["qwen3-coder", "qwen"],
    ["qwen2.5-72b-instruct", "qwen"],
    ["alibaba/qwq-32b", "qwen"],
    // Moonshot / Kimi
    ["kimi-k2.5", "moonshot"],
    ["moonshot-v1-128k", "moonshot"],
    // Meta / Llama
    ["llama-3.3-70b-instruct", "meta"],
    ["meta-llama/llama-4-scout", "meta"],
    // Mistral
    ["mistral-large-latest", "mistral"],
    ["codestral-2501", "mistral"],
    // xAI / Grok
    ["grok-4", "xai"],
    ["x-ai/grok-3-mini", "xai"],
    // Zhipu / GLM
    ["glm-5", "zhipu"],
    ["zhipuai/glm-4.5", "zhipu"],
    // MiniMax
    ["minimax-m1", "minimax"],
    ["minimax/abab6.5s-chat", "minimax"],
    // ByteDance / Seed / Doubao
    ["doubao-1-5-pro-32k", "bytedance"],
    ["seed-1.6-thinking", "bytedance"],
    ["bytedance/seed-coder", "bytedance"],
    ["volcengine/custom-endpoint", "bytedance"],
    // Local engines & routers
    ["ollama/phi4:14b", "ollama"],
    ["ollama/custom-local", "ollama"],
    ["ollama/llama3.3", "meta"],
    ["lmstudio/local-gguf-v1", "lmstudio"],
    ["lm-studio/custom-model", "lmstudio"],
    ["lmstudio/qwen3-coder", "qwen"],
    ["openrouter/auto", "openrouter"],
    ["openrouter/anthropic/claude-sonnet-4-6", "anthropic"],
    ["openrouter/google/gemini-2.5-pro", "gemini"],
    // Unknown / empty
    ["", null],
    ["   ", null],
    ["my-private-model", null],
  ])("resolves %j -> %j", (modelId, expected) => {
    expect(resolveModelVendorIcon(modelId)).toBe(expected);
  });
});
