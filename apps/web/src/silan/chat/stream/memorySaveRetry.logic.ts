import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_BODY_MAX_LENGTH,
  type SilanMemoryEntry,
  type SilanMemoryEntryChange,
} from "@t3tools/contracts/silan/memory";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";

// Refusals the user chose or policy enforces; retrying them would override that choice.
const DELIBERATE_SAVE_REFUSALS: ReadonlySet<string> = new Set([
  "recordingBlocked",
  "unconfirmedWebContent",
  "crossSpaceWriteForbidden",
  "offLimits",
  "accessDenied",
]);

/** Whether a settled turn tried to save memory and at least one save failed for a retryable reason. */
export function hasRetryableMemorySaveFailure(
  run: Pick<SilanRunSummary, "status" | "activity">,
): boolean {
  if (run.status === "running") return false;
  return (run.activity ?? []).some(
    (entry) =>
      entry.kind === "tool" &&
      entry.tool === "saveMemory" &&
      entry.error !== undefined &&
      !DELIBERATE_SAVE_REFUSALS.has(entry.error),
  );
}

const normalizeBody = (body: string) => body.trim().replace(/\s+/gu, " ").toLowerCase();

export type SilanMemorySaveRetryPlan =
  | { readonly kind: "alreadySaved" }
  | { readonly kind: "record"; readonly change: SilanMemoryEntryChange }
  | { readonly kind: "unavailable" };

/**
 * The failed save's own text is never sent to the client, so the retry records what the user
 * said in that turn, in their own words, as a stated fact they can edit later in memory.
 */
export function planSilanMemorySaveRetry(input: {
  readonly userText: string;
  readonly spaceId: SilanSpaceId | null;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
}): SilanMemorySaveRetryPlan {
  const body = input.userText.trim().slice(0, SILAN_MEMORY_BODY_MAX_LENGTH).trim();
  if (body.length === 0) return { kind: "unavailable" };
  const target = normalizeBody(body);
  const existing = input.memories.some(
    (entry) =>
      (entry.status === "active" || entry.status === "paused") &&
      normalizeBody(entry.body) === target,
  );
  if (existing) return { kind: "alreadySaved" };
  return {
    kind: "record",
    change: {
      action: "record",
      scope: input.spaceId ? { kind: "space", spaceId: input.spaceId } : { kind: "global" },
      kind: "fact",
      body,
    },
  };
}
