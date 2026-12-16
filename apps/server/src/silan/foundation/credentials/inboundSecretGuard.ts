import type {
  SilanAppendUserMessageInput,
  SilanCreateConversationInput,
  SilanEditAndResendLastMessageInput,
} from "@t3tools/contracts/silan/protocol";
import type { SilanMutateQueueInput } from "@t3tools/contracts/silan/queue";
import { detectHighConfidenceSecrets } from "@t3tools/shared/secretDetector";

/**
 * Replaces high-confidence secrets with a plaintext-free marker before user text is stored or
 * reaches a model. Clients without a pre-send check (REST, mobile, older builds) land here.
 */
export function scrubInboundSecrets(content: string): string {
  const matches = detectHighConfidenceSecrets(content);
  if (matches.length === 0) return content;
  let next = content;
  for (const match of matches.toSorted((left, right) => right.start - left.start)) {
    next = `${next.slice(0, match.start)}[SCRUBBED:${match.previewHint}]${next.slice(match.end)}`;
  }
  return next;
}

export function guardCreateConversationInput(
  input: SilanCreateConversationInput,
): SilanCreateConversationInput {
  if (input.allowPlaintextSecretSend === true || input.initialMessage === undefined) return input;
  const content = scrubInboundSecrets(input.initialMessage.content);
  return content === input.initialMessage.content
    ? input
    : { ...input, initialMessage: { ...input.initialMessage, content } };
}

export function guardAppendUserMessageInput(
  input: SilanAppendUserMessageInput,
): SilanAppendUserMessageInput {
  if (!("content" in input) || input.allowPlaintextSecretSend === true) return input;
  const content = scrubInboundSecrets(input.content);
  return content === input.content ? input : { ...input, content };
}

export function guardEditAndResendInput(
  input: SilanEditAndResendLastMessageInput,
): SilanEditAndResendLastMessageInput {
  if (input.allowPlaintextSecretSend === true) return input;
  const content = scrubInboundSecrets(input.content);
  return content === input.content ? input : { ...input, content };
}

export function guardMutateQueueInput(input: SilanMutateQueueInput): SilanMutateQueueInput {
  const change = input.change;
  if (
    (change.action !== "enqueue" && change.action !== "edit" && change.action !== "merge") ||
    change.content === undefined
  ) {
    return input;
  }
  const content = scrubInboundSecrets(change.content);
  return content === change.content ? input : { ...input, change: { ...change, content } };
}
