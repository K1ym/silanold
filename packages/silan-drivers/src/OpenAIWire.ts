import type { DriverMessage, DriverStreamEvent } from "./ModelTypes.ts";

const THOUGHT_TAG_PAIRS = [
  { open: "<thought>", close: "</thought>" },
  { open: "<think>", close: "</think>" },
  { open: "<thinking>", close: "</thinking>" },
] as const;

function suffixTagPrefixLength(text: string, tag: string): number {
  const lower = text.toLowerCase();
  const max = Math.min(lower.length, tag.length - 1);
  for (let len = max; len > 0; len -= 1) {
    if (lower.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

// Splits leading <think>/<thought>/<thinking> tags from local llama.cpp, Ollama, Qwen, or DeepSeek into reasoning-delta.
export function createThoughtTagSplitter() {
  let mode: "initial" | "inThought" | "body" = "initial";
  let closeTag = "</thought>";
  let pending = "";

  const push = (chunk: string, events: DriverStreamEvent[]) => {
    if (!chunk) return;
    if (mode === "body") {
      events.push({ type: "text-delta", text: chunk });
      return;
    }
    pending += chunk;
    while (pending.length > 0) {
      if (mode === "initial") {
        const trimmed = pending.trimStart();
        if (trimmed.length === 0) {
          if (pending.length >= 16) {
            events.push({ type: "text-delta", text: pending });
            pending = "";
            mode = "body";
          }
          return;
        }
        const lowerTrimmed = trimmed.toLowerCase();
        const matched = THOUGHT_TAG_PAIRS.find((pair) => lowerTrimmed.startsWith(pair.open));
        if (matched) {
          mode = "inThought";
          closeTag = matched.close;
          pending = trimmed.slice(matched.open.length);
          continue;
        }
        if (THOUGHT_TAG_PAIRS.some((pair) => pair.open.startsWith(lowerTrimmed))) {
          return;
        }
        mode = "body";
        events.push({ type: "text-delta", text: pending });
        pending = "";
        return;
      }
      if (mode === "inThought") {
        const closeIndex = pending.toLowerCase().indexOf(closeTag);
        if (closeIndex !== -1) {
          const thought = pending.slice(0, closeIndex);
          if (thought) events.push({ type: "reasoning-delta", text: thought });
          const after = pending.slice(closeIndex + closeTag.length).replace(/^\r?\n/, "");
          pending = "";
          mode = "body";
          if (after) events.push({ type: "text-delta", text: after });
          return;
        }
        const keep = suffixTagPrefixLength(pending, closeTag);
        const safe = pending.slice(0, pending.length - keep);
        if (safe) events.push({ type: "reasoning-delta", text: safe });
        pending = pending.slice(pending.length - keep);
        return;
      }
    }
  };

  const enterBody = (events: DriverStreamEvent[]) => {
    if (mode === "initial" && pending.length > 0) {
      if (pending.trim().length > 0) {
        events.push({ type: "text-delta", text: pending });
      }
      pending = "";
    }
    if (mode !== "inThought") mode = "body";
  };

  const flush = (events: DriverStreamEvent[]) => {
    if (!pending) return;
    events.push({
      type: mode === "inThought" ? "reasoning-delta" : "text-delta",
      text: pending,
    });
    pending = "";
  };

  return { push, enterBody, flush };
}

function extractReasoningDetails(
  details: ReadonlyArray<unknown> | null | undefined,
): string | undefined {
  if (!details?.length) return undefined;
  const parts: string[] = [];
  for (const item of details) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
    if (type.includes("encrypted")) continue;
    const text =
      typeof record.summary === "string" && record.summary.length > 0
        ? record.summary
        : typeof record.text === "string" && record.text.length > 0
          ? record.text
          : typeof record.thinking === "string" && record.thinking.length > 0
            ? record.thinking
            : undefined;
    if (text !== undefined) parts.push(text);
  }
  return parts.length > 0 ? parts.join("") : undefined;
}

export function extractDeltaReasoning(
  delta:
    | {
        readonly reasoning_content?: string | null | undefined;
        readonly reasoning?: string | null | undefined;
        readonly thinking?: string | null | undefined;
        readonly thought?: string | null | undefined;
        readonly reasoning_details?: ReadonlyArray<unknown> | null | undefined;
      }
    | undefined,
): string | undefined {
  if (!delta) return undefined;
  return (
    delta.reasoning_content ||
    delta.reasoning ||
    delta.thinking ||
    delta.thought ||
    extractReasoningDetails(delta.reasoning_details) ||
    undefined
  );
}

function toChatMessage(message: Exclude<DriverMessage, { readonly role: "system" }>) {
  switch (message.role) {
    case "user":
      if (!message.images?.length) return { role: "user" as const, content: message.content };
      return {
        role: "user" as const,
        content: [
          ...(message.content === "" ? [] : [{ type: "text" as const, text: message.content }]),
          ...message.images.map((image) => ({
            type: "image_url" as const,
            image_url: { url: image.url },
          })),
        ],
      };
    case "assistant":
      return {
        role: "assistant" as const,
        content: message.content,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.toolCallId,
                type: "function",
                function: { name: call.toolName, arguments: JSON.stringify(call.arguments) },
                ...(call.extraContent === undefined ? {} : { extra_content: call.extraContent }),
              })),
            }
          : {}),
      };
    case "tool":
      return {
        role: "tool" as const,
        tool_call_id: message.toolCallId,
        content: message.content,
      };
  }
}

export type OpenAIChatMessage =
  | { readonly role: "system"; readonly content: string }
  | ReturnType<typeof toChatMessage>;

type OpenAIChatUserMessage = Extract<ReturnType<typeof toChatMessage>, { readonly role: "user" }>;

function mergeContextIntoUser(
  message: OpenAIChatUserMessage,
  contextBlock: string,
  position: "prepend" | "append",
): OpenAIChatUserMessage {
  if (typeof message.content === "string") {
    const content =
      message.content === ""
        ? contextBlock
        : position === "prepend"
          ? `${contextBlock}\n\n${message.content}`
          : `${message.content}\n\n${contextBlock}`;
    return { role: "user", content };
  }
  const block = { type: "text" as const, text: contextBlock };
  return {
    role: "user",
    content: position === "prepend" ? [block, ...message.content] : [...message.content, block],
  };
}

// Local llama.cpp and OpenAI gateways reject mid-conversation system turns; fold leading system turns only.
export function toOpenAIChatMessages(
  messages: ReadonlyArray<DriverMessage>,
): Array<OpenAIChatMessage> {
  const leadingSystem: string[] = [];
  let index = 0;
  while (index < messages.length) {
    const current = messages[index];
    if (current?.role !== "system") break;
    leadingSystem.push(current.content);
    index += 1;
  }
  const out: Array<OpenAIChatMessage> =
    leadingSystem.length > 0 ? [{ role: "system", content: leadingSystem.join("\n\n") }] : [];

  while (index < messages.length) {
    const current = messages[index]!;
    if (current.role === "system") {
      const parts: string[] = [];
      while (index < messages.length) {
        const nextSystem = messages[index];
        if (nextSystem?.role !== "system") break;
        parts.push(nextSystem.content);
        index += 1;
      }
      const block = `<system_context>\n${parts.join("\n\n")}\n</system_context>`;
      const next = messages[index];
      if (next?.role === "user") {
        const converted = toChatMessage(next);
        if (converted.role === "user") {
          out.push(mergeContextIntoUser(converted, block, "prepend"));
        }
        index += 1;
        continue;
      }
      const prev = out.at(-1);
      if (prev?.role === "user") {
        out[out.length - 1] = mergeContextIntoUser(prev, block, "append");
        continue;
      }
      out.push({ role: "user", content: block });
      continue;
    }
    out.push(toChatMessage(current));
    index += 1;
  }
  return out;
}
