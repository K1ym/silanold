import type { SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";

const MAX_DISTINCT_MEMORY_WRITES_PER_TURN = 8;
const MAX_MEMORY_RETRIES_PER_TARGET = 3;
const MAX_MEMORY_WRITE_FAILURES_PER_TURN = 3;
const MAX_DISCOVERY_CALLS_PER_TURN = 2;
const MAX_DELEGATION_DISCOVERY_STEPS_PER_TURN = 3;

export type TurnToolLimitReason =
  | "memoryWriteLimit"
  | "repeatedIdenticalCall"
  | "discoveryLimit"
  | "delegationStepLimit";

const DELEGATION_DISCOVERY_TOOLS = new Set<string>([
  "discoverSilanTools",
  "listAvailableExecutors",
  "listMountableProjects",
  "proposeWork",
]);

/**
 * Compact system prompt used on bare lightweight turns (e.g. "好的，谢谢", "ok", "hi")
 * so casual acknowledgements stay well under 2,000 input tokens (SILAN-007).
 */
export const SILAN_LIGHTWEIGHT_SYSTEM_PROMPT =
  "You are Silan. Reply naturally and briefly in the user's language (fall back to uiLocale only when the message has no clear language signal). Match the light tone with a short sentence or two; do not append follow-up menus or mention internal IDs or tool names. If the user turns out to need workspace tools, call discoverSilanTools first.";

export const LIGHTWEIGHT_RECENT_TURNS_LIMIT = 2;

export function createForegroundTurnBudget() {
  const turnCallCounts = new Map<string, number>();
  const memoryTargetCounts = new Map<string, number>();
  const seenDiscoveryQueries = new Set<string>();
  let distinctMemoryTargets = 0;
  let memoryWriteFailures = 0;
  let discoveryCalls = 0;
  let delegationDiscoverySteps = 0;
  let delegationDiscoveryRound = -1;
  let stopTools = false;

  return {
    get shouldStopTools(): boolean {
      return stopTools;
    },

    markStopTools(): void {
      stopTools = true;
    },

    checkTurnLimit(
      call: SilanModelToolCall,
      key: string,
      target: ReadonlyArray<unknown> | undefined,
      repeatedWrite: boolean,
      consecutiveReads: number,
      iteration: number,
    ): TurnToolLimitReason | undefined {
      const count = turnCallCounts.get(key) ?? 0;
      if (call.toolName === "saveMemory") {
        const targetKey = target !== undefined ? stableStringify(target) : key;
        const targetCount = (memoryTargetCounts.get(targetKey) ?? 0) + 1;
        memoryTargetCounts.set(targetKey, targetCount);
        if (targetCount === 1) {
          distinctMemoryTargets += 1;
        }
        if (
          targetCount > MAX_MEMORY_RETRIES_PER_TARGET ||
          distinctMemoryTargets > MAX_DISTINCT_MEMORY_WRITES_PER_TURN ||
          memoryWriteFailures >= MAX_MEMORY_WRITE_FAILURES_PER_TURN
        ) {
          stopTools = true;
          return "memoryWriteLimit";
        }
      }
      if (call.toolName === "discoverSilanTools") {
        const rawQuery =
          typeof call.arguments.query === "string" ? call.arguments.query.trim().toLowerCase() : "";
        discoveryCalls += 1;
        if (
          discoveryCalls > MAX_DISCOVERY_CALLS_PER_TURN ||
          (rawQuery.length > 0 && seenDiscoveryQueries.has(rawQuery))
        ) {
          stopTools = true;
          return "discoveryLimit";
        }
        if (rawQuery.length > 0) seenDiscoveryQueries.add(rawQuery);
      }
      if (DELEGATION_DISCOVERY_TOOLS.has(call.toolName)) {
        if (delegationDiscoveryRound !== iteration) {
          delegationDiscoveryRound = iteration;
          delegationDiscoverySteps += 1;
        }
        if (delegationDiscoverySteps > MAX_DELEGATION_DISCOVERY_STEPS_PER_TURN) {
          stopTools = true;
          return "delegationStepLimit";
        }
      }
      if (repeatedWrite || consecutiveReads > 3 || count >= 3) stopTools = true;
      if (count >= 3) return "repeatedIdenticalCall";
      if (consecutiveReads < 3) turnCallCounts.set(key, count + 1);
      return undefined;
    },

    recordToolOutcome(call: SilanModelToolCall, responseContent: string): void {
      if (call.toolName === "saveMemory" && responseContent.includes('"error":')) {
        memoryWriteFailures += 1;
        if (memoryWriteFailures >= MAX_MEMORY_WRITE_FAILURES_PER_TURN) {
          stopTools = true;
        }
      }
      if (
        call.toolName === "proposeWork" &&
        (responseContent.includes('"retryable":false') ||
          responseContent.includes('"error":"conflict"') ||
          responseContent.includes('"error":"proposalLimit"'))
      ) {
        stopTools = true;
      }
    },
  };
}
