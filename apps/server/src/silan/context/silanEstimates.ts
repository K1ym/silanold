import type {
  SilanModelMessage,
  SilanModelToolDefinition,
} from "@t3tools/contracts/silan/protocol";

const utf8 = new TextEncoder();
export const bytes = (value: string) => utf8.encode(value).byteLength;
const cjk = /[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/gu;

export function estimateSilanText(value: string) {
  let units = bytes(value);
  for (const _match of value.matchAll(cjk)) units += 1;
  return units / 4;
}

export function estimateSilanToolResult(content: string) {
  return Math.ceil(estimateSilanText(JSON.stringify(content)));
}

export function utf8Prefix(text: string, maxBytes: number) {
  const buffer = utf8.encode(text);
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(0, end));
}

export function utf8Suffix(text: string, maxBytes: number) {
  const buffer = utf8.encode(text);
  if (buffer.length <= maxBytes) return text;
  let start = buffer.length - maxBytes;
  while (start < buffer.length && ((buffer[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(start));
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const SILAN_DEFAULT_WINDOW = 128_000;
export const SILAN_DEFAULT_OUTPUT_TOKENS = 32_768;
const SILAN_CONTEXT_OUTPUT_RESERVE_CAP = 16_384;

export const silanExchangeBudget = (window = SILAN_DEFAULT_WINDOW) =>
  Math.min(Math.floor(window / 4), clamp(Math.floor(window * 0.12), 4_096, 24_000));
/** Input-side output reserve used during context assembly so large output caps never starve history. */
export const silanContextOutputReserve = (
  window = SILAN_DEFAULT_WINDOW,
  maxOutputTokens?: number,
) =>
  Math.min(
    maxOutputTokens ?? SILAN_CONTEXT_OUTPUT_RESERVE_CAP,
    SILAN_CONTEXT_OUTPUT_RESERVE_CAP,
    Math.floor(window / 4),
  );
/** Per-round output cap sent to the model; honors explicit user/model configuration. */
export const silanOutputBudget = (window = SILAN_DEFAULT_WINDOW, maxOutputTokens?: number) =>
  maxOutputTokens !== undefined
    ? Math.min(maxOutputTokens, Math.max(1_024, window - 1_024))
    : Math.min(SILAN_DEFAULT_OUTPUT_TOKENS, Math.max(1_024, Math.floor(window / 2)));
export const silanBaseBudget = (window = SILAN_DEFAULT_WINDOW, maxOutputTokens?: number) =>
  window - silanContextOutputReserve(window, maxOutputTokens) - silanExchangeBudget(window);
export const silanMemoryL0Budget = (window = SILAN_DEFAULT_WINDOW) =>
  clamp(Math.round(window * 0.01), 300, 1_200);
export const silanMemoryL1Budget = (window = SILAN_DEFAULT_WINDOW) =>
  clamp(Math.round(window * 0.015), 400, 2_400);
export const silanAnchorBudget = (window = SILAN_DEFAULT_WINDOW) =>
  clamp(Math.round(window * 0.015), 800, 2_400);
export const SUMMARY_OUTPUT_TOKENS = 512;
export const SUMMARY_SOURCE_LIMIT = 12;
export const RECENT_TURN_LIMIT = 32;
// Without a checkpoint the raw recent window is the only history, so it is
// allowed to fill the context budget rather than the compacted-tail size.
export const UNCOMPACTED_TURN_LIMIT = 256;

const IMAGE_TOKEN_ESTIMATE = 1_024;

export function estimateSilanInput(
  messages: ReadonlyArray<SilanModelMessage>,
  tools: ReadonlyArray<SilanModelToolDefinition> = [],
) {
  let imageCount = 0;
  let hasImages = false;
  for (const message of messages) {
    if (message.role === "user" && message.images && message.images.length > 0) {
      hasImages = true;
      imageCount += message.images.length;
    }
  }
  const textMessages = hasImages
    ? messages.map((message) => {
        if (message.role === "user" && message.images && message.images.length > 0) {
          const { images: _images, ...textOnly } = message;
          return textOnly;
        }
        return message;
      })
    : messages;
  return (
    16 +
    messages.length * 4 +
    imageCount * IMAGE_TOKEN_ESTIMATE +
    estimateSilanText(JSON.stringify(textMessages)) +
    estimateSilanText(JSON.stringify(tools))
  );
}

export function estimateSilanExchange(exchange: ReadonlyArray<SilanModelMessage>) {
  // An appended message includes its separator from the preceding base message.
  return exchange.length === 0 ? 0 : estimateSilanInput(exchange) - estimateSilanInput([]) + 0.25;
}
