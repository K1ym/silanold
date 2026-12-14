import type {
  DriverImageInput,
  DriverMessage,
  DriverReasoningEffort,
  DriverToolDefinition,
} from "./ModelTypes.ts";

export const ANTHROPIC_VERSION = "2023-06-01";
export const ANTHROPIC_INTERLEAVED_THINKING_BETA = "interleaved-thinking-2025-05-14";

const EPHEMERAL_CACHE_CONTROL = { type: "ephemeral" } as const;
const MAX_CACHE_BREAKPOINTS = 4;
const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;
const DEFAULT_MAX_OUTPUT_CAP_TOKENS = 64_000;
const MIN_THINKING_BUDGET_TOKENS = 1_024;
const THINKING_OUTPUT_HEADROOM_TOKENS = 4_096;

const ANTHROPIC_THINKING_BUDGETS: Readonly<Record<Exclude<DriverReasoningEffort, "none">, number>> =
  {
    minimal: 1_024,
    low: 2_048,
    medium: 8_192,
    high: 16_384,
    xhigh: 31_999,
  };

const DATA_URI_BASE64_PATTERN = /^data:([^;,]+);base64,(.+)$/i;
const INTERLEAVED_THINKING_MODEL_PATTERN =
  /^claude-(?:(?:opus|sonnet|haiku|fable)-[45]|[45])(?:[-._]|$)/i;

type CacheControl = typeof EPHEMERAL_CACHE_CONTROL;

export interface AnthropicSystemBlock {
  readonly type: "text";
  readonly text: string;
  cache_control?: CacheControl;
}

type AnthropicTextBlock = {
  readonly type: "text";
  readonly text: string;
  cache_control?: CacheControl;
};

type AnthropicImageBlock = {
  readonly type: "image";
  readonly source:
    | { readonly type: "base64"; readonly media_type: string; readonly data: string }
    | { readonly type: "url"; readonly url: string };
  cache_control?: CacheControl;
};

type AnthropicThinkingBlock = {
  readonly type: "thinking";
  readonly thinking: string;
  readonly signature: string;
};

type AnthropicRedactedThinkingBlock = {
  readonly type: "redacted_thinking";
  readonly data: string;
};

type AnthropicToolUseBlock = {
  readonly type: "tool_use";
  readonly id: string;
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
  cache_control?: CacheControl;
};

type AnthropicToolResultBlock = {
  readonly type: "tool_result";
  readonly tool_use_id: string;
  readonly content: string;
  cache_control?: CacheControl;
};

export type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicThinkingBlock
  | AnthropicRedactedThinkingBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock;

export interface AnthropicWireMessage {
  readonly role: "user" | "assistant";
  readonly content: AnthropicContentBlock[];
}

export interface AnthropicWireTool {
  readonly name: string;
  readonly description?: string | undefined;
  readonly input_schema: Readonly<Record<string, unknown>>;
}

export function normalizeAnthropicBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (cleanPath === "" || cleanPath === "/") {
      return `${parsed.origin}/v1`;
    }
    if (/\/v1\/messages$/i.test(cleanPath)) {
      return `${parsed.origin}${cleanPath.slice(0, -"/messages".length)}`;
    }
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
  }
}

export function isInterleavedThinkingModel(model: string): boolean {
  const trimmed = model.trim().toLowerCase();
  const bare = trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
  return INTERLEAVED_THINKING_MODEL_PATTERN.test(bare);
}

export function resolveAnthropicThinkingConfig(options: {
  readonly requestedMaxTokens?: number | undefined;
  readonly effort?: DriverReasoningEffort | undefined;
  readonly disableThinking?: boolean | undefined;
}): {
  readonly maxTokens: number;
  readonly thinking?: { readonly type: "enabled"; readonly budget_tokens: number };
} {
  const baseMaxTokens = Math.max(
    1,
    Math.min(
      DEFAULT_MAX_OUTPUT_CAP_TOKENS,
      options.requestedMaxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    ),
  );
  if (options.disableThinking || options.effort === undefined || options.effort === "none") {
    return { maxTokens: baseMaxTokens };
  }

  const targetBudget = ANTHROPIC_THINKING_BUDGETS[options.effort];
  let budgetTokens = Math.min(
    targetBudget,
    DEFAULT_MAX_OUTPUT_CAP_TOKENS - MIN_THINKING_BUDGET_TOKENS,
  );
  const maxTokens = Math.min(
    DEFAULT_MAX_OUTPUT_CAP_TOKENS,
    Math.max(baseMaxTokens, budgetTokens + THINKING_OUTPUT_HEADROOM_TOKENS),
  );
  if (maxTokens <= budgetTokens) {
    budgetTokens = Math.max(MIN_THINKING_BUDGET_TOKENS, maxTokens - MIN_THINKING_BUDGET_TOKENS);
  }
  if (maxTokens <= budgetTokens) {
    return { maxTokens: baseMaxTokens };
  }
  return {
    maxTokens,
    thinking: { type: "enabled", budget_tokens: budgetTokens },
  };
}

export function buildAnthropicTools(
  tools: ReadonlyArray<DriverToolDefinition> | undefined,
): ReadonlyArray<AnthropicWireTool> | undefined {
  if (!tools?.length) return undefined;
  return tools.map((tool) => ({
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    input_schema:
      typeof tool.parameters.type === "string"
        ? tool.parameters
        : { type: "object", ...tool.parameters },
  }));
}

function toImageBlock(image: DriverImageInput): AnthropicImageBlock {
  const match = DATA_URI_BASE64_PATTERN.exec(image.url.trim());
  if (match?.[1] && match[2]) {
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: match[1].trim(),
        data: match[2],
      },
    };
  }
  return {
    type: "image",
    source: {
      type: "url",
      url: image.url,
    },
  };
}

function isThinkingBlock(
  block: AnthropicContentBlock,
): block is AnthropicThinkingBlock | AnthropicRedactedThinkingBlock {
  return block.type === "thinking" || block.type === "redacted_thinking";
}

function mergeUserBlocks(
  existing: ReadonlyArray<AnthropicContentBlock>,
  incoming: ReadonlyArray<AnthropicContentBlock>,
): AnthropicContentBlock[] {
  const toolResults: AnthropicContentBlock[] = [];
  const other: AnthropicContentBlock[] = [];
  for (const block of [...existing, ...incoming]) {
    if (block.type === "tool_result") toolResults.push(block);
    else other.push(block);
  }
  return [...toolResults, ...other];
}

function mergeAssistantBlocks(
  existing: ReadonlyArray<AnthropicContentBlock>,
  incoming: ReadonlyArray<AnthropicContentBlock>,
): AnthropicContentBlock[] {
  const thinking: AnthropicContentBlock[] = [];
  const other: AnthropicContentBlock[] = [];
  for (const block of [...existing, ...incoming]) {
    if (isThinkingBlock(block)) thinking.push(block);
    else other.push(block);
  }
  return [...thinking, ...other];
}

function pushMessage(
  out: AnthropicWireMessage[],
  role: "user" | "assistant",
  blocks: ReadonlyArray<AnthropicContentBlock>,
) {
  if (blocks.length === 0) return;
  const previous = out.at(-1);
  if (previous?.role === role) {
    previous.content.splice(
      0,
      previous.content.length,
      ...(role === "user"
        ? mergeUserBlocks(previous.content, blocks)
        : mergeAssistantBlocks(previous.content, blocks)),
    );
    return;
  }
  out.push({
    role,
    content: role === "user" ? mergeUserBlocks([], blocks) : mergeAssistantBlocks([], blocks),
  });
}

function markLastCacheableBlock(message: AnthropicWireMessage): boolean {
  for (let i = message.content.length - 1; i >= 0; i -= 1) {
    const block = message.content[i];
    if (!block || isThinkingBlock(block)) continue;
    if (block.cache_control !== undefined) return false;
    if (block.type === "text" && block.text.length === 0) continue;
    block.cache_control = EPHEMERAL_CACHE_CONTROL;
    return true;
  }
  return false;
}

export function buildAnthropicRequestPayload(messages: ReadonlyArray<DriverMessage>): {
  readonly system?: ReadonlyArray<AnthropicSystemBlock>;
  readonly messages: ReadonlyArray<AnthropicWireMessage>;
} {
  const system: AnthropicSystemBlock[] = [];
  let index = 0;
  while (index < messages.length) {
    const current = messages[index];
    if (current?.role !== "system") break;
    if (current.content.length > 0) {
      system.push({ type: "text", text: current.content });
    }
    index += 1;
  }

  let breakpoints = 0;
  const lastSystem = system.at(-1);
  if (lastSystem !== undefined) {
    lastSystem.cache_control = EPHEMERAL_CACHE_CONTROL;
    breakpoints += 1;
  }

  const out: AnthropicWireMessage[] = [];
  let pendingSystemBlocks: AnthropicTextBlock[] = [];

  while (index < messages.length) {
    const current = messages[index]!;
    if (current.role === "system") {
      const parts: string[] = [];
      while (index < messages.length) {
        const nextSystem = messages[index];
        if (nextSystem?.role !== "system") break;
        if (nextSystem.content.length > 0) parts.push(nextSystem.content);
        index += 1;
      }
      if (parts.length > 0) {
        pendingSystemBlocks.push({
          type: "text",
          text: `<system_context>\n${parts.join("\n\n")}\n</system_context>`,
        });
      }
      continue;
    }

    switch (current.role) {
      case "user": {
        const blocks: AnthropicContentBlock[] = [...pendingSystemBlocks];
        pendingSystemBlocks = [];
        if (current.content.length > 0) {
          blocks.push({ type: "text", text: current.content });
        }
        for (const image of current.images ?? []) {
          blocks.push(toImageBlock(image));
        }
        pushMessage(out, "user", blocks);
        break;
      }
      case "tool": {
        const blocks: AnthropicContentBlock[] = [
          {
            type: "tool_result",
            tool_use_id: current.toolCallId,
            content: current.content,
          },
          ...pendingSystemBlocks,
        ];
        pendingSystemBlocks = [];
        pushMessage(out, "user", blocks);
        break;
      }
      case "assistant": {
        if (pendingSystemBlocks.length > 0) {
          pushMessage(out, "user", pendingSystemBlocks);
          pendingSystemBlocks = [];
        }
        const blocks: AnthropicContentBlock[] = [];
        const sortedReasoning = [...(current.reasoning ?? [])].sort((a, b) => a.index - b.index);
        for (const entry of sortedReasoning) {
          if (entry.item.type === "thinking") {
            blocks.push({
              type: "thinking",
              thinking: entry.item.thinking,
              signature: entry.item.signature,
            });
          } else {
            blocks.push({
              type: "redacted_thinking",
              data: entry.item.data,
            });
          }
        }
        if (current.content !== null && current.content.length > 0) {
          blocks.push({ type: "text", text: current.content });
        }
        const sortedCalls = [...(current.toolCalls ?? [])].sort((a, b) => a.index - b.index);
        for (const call of sortedCalls) {
          blocks.push({
            type: "tool_use",
            id: call.toolCallId,
            name: call.toolName,
            input: call.arguments,
          });
        }
        pushMessage(out, "assistant", blocks);
        break;
      }
    }
    index += 1;
  }

  if (pendingSystemBlocks.length > 0) {
    pushMessage(out, "user", pendingSystemBlocks);
  }
  if (out.length === 0 || out[0]?.role !== "user") {
    out.unshift({ role: "user", content: [{ type: "text", text: "Continue." }] });
  }

  const candidateIndexes =
    out.length >= 2 ? [out.length - 2, out.length - 1] : out.length === 1 ? [0] : [];
  for (const candidateIndex of candidateIndexes) {
    if (breakpoints >= MAX_CACHE_BREAKPOINTS) break;
    const message = out[candidateIndex];
    if (message && markLastCacheableBlock(message)) {
      breakpoints += 1;
    }
  }

  return {
    ...(system.length > 0 ? { system } : {}),
    messages: out,
  };
}
