import type { SilanModelMessage, SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import type { SilanWorkId } from "@t3tools/contracts/silan/work";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

import type { SilanJob, SilanOutbox } from "../foundation/SilanOutbox.ts";
import type { SilanRunStore } from "../foundation/SilanRunStore.ts";
import type { RuntimeRun, RuntimeRunText } from "./SilanForegroundContext.ts";
import type * as SilanRunControl from "./SilanRunControl.ts";
import type * as SilanService from "./SilanService.ts";
import { attachActivityDuration, type RunExchange } from "./SilanStreamRound.ts";
import { summarizeSilanToolTarget } from "./SilanTools.ts";
import { recordRoundToolActivity } from "./tools/roundExchange.ts";

interface CoordinatorEventLike {
  readonly kind: string;
  readonly workId?: SilanWorkId | null | undefined;
}

/**
 * When a `coordinator_continuation` run wakes on `work_unblocked` for a user-approved
 * `silanMcp` write, execute that MCP write once deterministically and seed the real
 * tool output into `exchange` so the assistant reply always surfaces the result in chat.
 */
export const executeApprovedMcpContinuations = Effect.fn(
  "SilanRuntime.executeApprovedMcpContinuations",
)(function* (deps: {
  readonly job: SilanJob;
  readonly run: RuntimeRun;
  readonly text: RuntimeRunText;
  readonly control: SilanRunControl.SilanRunControl["Service"];
  readonly outbox: SilanOutbox["Service"];
  readonly runs: SilanRunStore["Service"];
  readonly service: SilanService.SilanService["Service"];
  readonly coordinatorEvents: ReadonlyArray<CoordinatorEventLike> | undefined;
  readonly exchange: RunExchange[];
  readonly getVisibleTextLength: () => number;
}): Effect.fn.Return<boolean, SqlError.SqlError> {
  if (deps.run.origin !== "coordinator_continuation" || !deps.coordinatorEvents?.length) {
    return false;
  }
  const workIds = [
    ...new Set(
      deps.coordinatorEvents
        .filter((event) => event.kind === "work_unblocked" && event.workId != null)
        .map((event) => event.workId as SilanWorkId),
    ),
  ];
  if (workIds.length === 0) return false;

  const toolCalls: SilanModelToolCall[] = [];
  const toolMessages: SilanModelMessage[] = [];
  let executedAny = false;

  for (const workId of workIds) {
    const startedAt = yield* Clock.currentTimeMillis;
    const outcome = yield* deps.service
      .invokeApprovedMcpWork(deps.job, deps.run, workId)
      .pipe(Effect.result);
    if (Result.isFailure(outcome) || outcome.success === undefined) continue;
    const { work, mcpResult } = outcome.success;
    const operation = work.mcpOperation;
    if (!operation) continue;
    executedAny = true;
    const toolCallId = `mcp_approved_${work.id}`;
    const index = toolCalls.length;
    toolCalls.push({
      index,
      toolCallId,
      toolName: operation.tool,
      arguments: operation.arguments,
    });
    toolMessages.push({
      role: "tool",
      toolCallId,
      content: encodeJson({
        workId: work.id,
        status: work.status,
        executed: true,
        label: operation.label,
        result: mcpResult
          ? {
              ok: mcpResult.ok,
              ...(mcpResult.content !== undefined ? { content: mcpResult.content } : {}),
              ...(mcpResult.structuredContent !== undefined
                ? { structuredContent: mcpResult.structuredContent }
                : {}),
              ...(mcpResult.summary !== undefined ? { summary: mcpResult.summary } : {}),
            }
          : null,
        notice:
          "The user approved this MCP write and it has now completed. Report the exact result clearly to the user without proposing another approval.",
      }),
    });
    const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAt);
    const target = summarizeSilanToolTarget(operation.label);
    const activity = attachActivityDuration(
      {
        kind: "tool",
        tool: operation.tool,
        ...(target === undefined ? {} : { target }),
        mutating: true,
      },
      durationMs,
      deps.getVisibleTextLength(),
    );
    if (activity) {
      yield* recordRoundToolActivity(
        {
          control: deps.control,
          outbox: deps.outbox,
          runs: deps.runs,
          job: deps.job,
          run: deps.run,
          text: deps.text,
        },
        activity,
      );
    }
  }

  if (toolCalls.length > 0) {
    deps.exchange.push({
      messages: [{ role: "assistant", content: null, toolCalls }, ...toolMessages],
    });
  }
  return executedAny;
});
