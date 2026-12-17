import type { CommandId } from "@t3tools/contracts";
import { IsoDateTime } from "@t3tools/contracts";
import type { SilanWorkAction } from "@t3tools/contracts/silan/delegation";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { SilanMcpError } from "@t3tools/contracts/silan/mcp";
import type { SilanAccessDeniedError, SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import {
  SilanWork,
  type SilanDecideWorkResult,
  type SilanWorkId,
  type SilanWorkMcpResult,
} from "@t3tools/contracts/silan/work";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { NoteRun, SilanServiceContext } from "./shared.ts";

const decodeWork = Schema.decodeSync(Schema.fromJsonString(SilanWork));
const MAX_MCP_SUMMARY_CHARS = 4_000;

export interface ProposeRunMcpWriteInput {
  readonly server: string;
  readonly tool: string;
  readonly arguments: SilanModelToolCall["arguments"];
  readonly goal: string;
  readonly askUser: boolean;
  readonly approvalReason?: string;
  readonly actions?: ReadonlyArray<SilanWorkAction>;
}

export type ProposeRunMcpWriteResult = SilanDecideWorkResult & {
  readonly deduplicated?: true;
  readonly alreadyCompleted?: true;
  readonly alreadyApproved?: true;
  readonly rejected?: true;
};

export interface InvokeApprovedMcpWorkResult {
  readonly work: SilanWork;
  readonly executed: boolean;
  readonly mcpResult?: SilanWorkMcpResult;
}

function formatMcpResultSummary(
  content: ReadonlyArray<unknown> | undefined,
  structuredContent: unknown,
): string | undefined {
  const parts: string[] = [];
  for (const item of content ?? []) {
    if (
      typeof item === "object" &&
      item !== null &&
      "text" in item &&
      typeof (item as { text?: unknown }).text === "string"
    ) {
      const trimmed = (item as { text: string }).text.trim();
      if (trimmed.length > 0) parts.push(trimmed);
    }
  }
  if (parts.length > 0) {
    return parts.join("\n").slice(0, MAX_MCP_SUMMARY_CHARS);
  }
  if (structuredContent !== undefined) {
    try {
      const encoded = JSON.stringify(structuredContent);
      if (encoded && encoded.length > 0) return encoded.slice(0, MAX_MCP_SUMMARY_CHARS);
    } catch {
      // Fall through if structuredContent is not JSON-serializable.
    }
  }
  return undefined;
}

function buildMcpWorkResult(
  result: Record<string, unknown>,
  completedAt: string,
): SilanWorkMcpResult {
  const rawContent = result["content"];
  const content = Array.isArray(rawContent) ? [...rawContent] : undefined;
  const structuredContent = result["structuredContent"];
  const summary = formatMcpResultSummary(content, structuredContent);
  return {
    ok: result["isError"] !== true,
    ...(content !== undefined ? { content } : {}),
    ...(structuredContent !== undefined ? { structuredContent } : {}),
    ...(summary !== undefined ? { summary } : {}),
    completedAt: IsoDateTime.make(completedAt),
  };
}

type MatchingMcpWork =
  | { readonly kind: "completed"; readonly work: SilanWork; readonly sourceRunId: string }
  | { readonly kind: "approved"; readonly work: SilanWork; readonly sourceRunId: string }
  | { readonly kind: "proposed"; readonly work: SilanWork; readonly sourceRunId: string }
  | { readonly kind: "revoked"; readonly work: SilanWork; readonly sourceRunId: string };

/**
 * Finds the latest MCP write Work in the same conversation matching `(tool, canonicalArgs)`
 * so duplicate approval proposals reuse pending/approved/completed works and respect rejections.
 */
const findMatchingMcpWork = Effect.fn("SilanMcpWork.findMatching")(function* (
  sql: SqlClient.SqlClient,
  owner: SilanStore.SilanOwner,
  conversationId: SilanConversationId,
  toolName: string,
  canonicalArgs: string,
  nowMs: number,
): Effect.fn.Return<MatchingMcpWork | undefined> {
  const rows = yield* sql<{
    readonly json: string;
    readonly status: string;
    readonly expiresAtMs: number;
    readonly budgetUsed: number;
    readonly sourceRunId: string;
  }>`
    SELECT work_json AS json, status, expires_at_ms AS expiresAtMs,
      budget_used AS budgetUsed, source_run_id AS sourceRunId
    FROM silan_work
    WHERE environment_id = ${owner.environmentId}
      AND owner_scope = ${owner.ownerScope}
      AND principal_id = ${owner.principalId}
      AND conversation_id = ${conversationId}
      AND json_extract(work_json, '$.executor.kind') = 'silanMcp'
      AND json_extract(work_json, '$.mcpOperation.tool') = ${toolName}
    ORDER BY rowid DESC
    LIMIT 32
  `.pipe(Effect.orDie);

  for (const row of rows) {
    const work = decodeWork(row.json);
    if (!work.mcpOperation) continue;
    if (stableStringify(work.mcpOperation.arguments) !== canonicalArgs) continue;
    if (row.status === "completed") {
      return { kind: "completed", work, sourceRunId: row.sourceRunId };
    }
    if (row.status === "approved" && row.expiresAtMs > nowMs && row.budgetUsed === 0) {
      return { kind: "approved", work, sourceRunId: row.sourceRunId };
    }
    if (row.status === "proposed" && row.expiresAtMs > nowMs) {
      return { kind: "proposed", work, sourceRunId: row.sourceRunId };
    }
    if (row.status === "revoked") {
      return { kind: "revoked", work, sourceRunId: row.sourceRunId };
    }
  }
  return undefined;
});

export function makeMcpWorkMethods(
  { store, work, mcp, control }: SilanServiceContext,
  sql: SqlClient.SqlClient,
  publishWorkChange: (work: SilanWork, sequence: number) => Effect.Effect<void>,
  publishWork: (
    committed: SilanStore.Committed<SilanDecideWorkResult>,
  ) => Effect.Effect<SilanDecideWorkResult>,
) {
  const mcpUnavailable = Effect.fail(new SilanMcpError({ reason: "unavailable" }));

  const invokeRunMcp = Effect.fn("SilanService.invokeRunMcp")(
    function* (
      job: SilanJob,
      run: NoteRun,
      call: SilanModelToolCall,
      category: "read" | "write",
      beforeWrite: Effect.Effect<void, SqlError.SqlError | SilanAccessDeniedError>,
    ) {
      if (!mcp) return yield* mcpUnavailable;
      const authorize = control
        .fenceRunning(job, run)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      const owner = yield* authorize;
      const conversation = yield* store.readConversation(owner, run.conversationId);
      const callSpaceId = conversation.spaceId ?? null;
      if (category === "read") {
        return yield* mcp.invoke(
          authorize,
          call.toolName,
          call.arguments,
          "read",
          undefined,
          callSpaceId,
        );
      }
      const { workId, claimId } = yield* Effect.acquireRelease(
        work.claimMcp(authorize, run, call),
        ({ workId, claimId }) => work.releaseClaim(workId, claimId).pipe(Effect.orDie),
      );
      const result = yield* mcp.invoke(
        authorize,
        call.toolName,
        call.arguments,
        "write",
        work
          .withClaim(authorize, workId, claimId, () => beforeWrite)
          .pipe(Effect.mapError(() => new SilanMcpError({ reason: "denied" }))),
        callSpaceId,
      );
      if (!result.isError) {
        const now = DateTime.formatIso(yield* DateTime.now);
        const mcpResult = buildMcpWorkResult(result, now);
        const committed = yield* work.commitResult(authorize, workId, claimId, Effect.void, {
          adjustWork: (current) => ({ ...current, mcpResult }),
        });
        yield* sql`
          UPDATE silan_coordinator_events SET consumed_at = ${now}
          WHERE work_id = ${workId} AND kind = 'work_unblocked' AND consumed_at IS NULL
        `.pipe(Effect.ignore);
        yield* publishWorkChange(committed.work, committed.sequence);
      }
      return result;
    },
    Effect.scoped,
    Effect.catchTags({
      SilanWorkError: () => Effect.fail(new SilanMcpError({ reason: "denied" })),
      SqlError: () => Effect.fail(new SilanMcpError({ reason: "failed" })),
      SilanConversationNotFoundError: () => Effect.fail(new SilanMcpError({ reason: "denied" })),
    }),
  );

  const invokeApprovedMcpWork = Effect.fn("SilanService.invokeApprovedMcpWork")(
    function* (job: SilanJob, run: NoteRun, workId: SilanWorkId) {
      if (!mcp) return undefined;
      const authorize = control
        .fenceRunning(job, run)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      const owner = yield* authorize;
      const { work: current } = yield* work.get(authorize, {
        conversationId: run.conversationId,
        workId,
      });
      if (current.executor.kind !== "silanMcp" || !current.mcpOperation) return undefined;
      if (current.status === "completed") {
        return {
          work: current,
          executed: false,
          ...(current.mcpResult === undefined ? {} : { mcpResult: current.mcpResult }),
        } satisfies InvokeApprovedMcpWorkResult;
      }
      if (current.status !== "approved") return undefined;
      const conversation = yield* store.readConversation(owner, run.conversationId);
      const op = current.mcpOperation;
      const { workId: claimedWorkId, claimId } = yield* Effect.acquireRelease(
        work.claimMcp(authorize, run, { toolName: op.tool, arguments: op.arguments }),
        ({ workId: wid, claimId: cid }) => work.releaseClaim(wid, cid).pipe(Effect.orDie),
      );
      const result = yield* mcp.invoke(
        authorize,
        op.tool,
        op.arguments,
        "write",
        work
          .withClaim(authorize, claimedWorkId, claimId, () => Effect.void)
          .pipe(Effect.mapError(() => new SilanMcpError({ reason: "denied" }))),
        conversation.spaceId ?? null,
      );
      const now = DateTime.formatIso(yield* DateTime.now);
      const mcpResult = buildMcpWorkResult(result, now);
      if (!result.isError) {
        const committed = yield* work.commitResult(authorize, claimedWorkId, claimId, Effect.void, {
          adjustWork: (w) => ({ ...w, mcpResult }),
        });
        yield* publishWorkChange(committed.work, committed.sequence);
        return {
          work: committed.work,
          executed: true,
          mcpResult,
        } satisfies InvokeApprovedMcpWorkResult;
      }
      return {
        work: current,
        executed: true,
        mcpResult,
      } satisfies InvokeApprovedMcpWorkResult;
    },
    Effect.scoped,
    Effect.catchTags({
      SilanWorkError: () => Effect.undefined,
      SilanMcpError: () => Effect.undefined,
      SqlError: () => Effect.undefined,
      SilanConversationNotFoundError: () => Effect.undefined,
      SilanAccessDeniedError: () => Effect.undefined,
    }),
  );

  const runMcpTools = Effect.fn("SilanService.runMcpTools")(function* (
    job: SilanJob,
    run: NoteRun,
  ) {
    if (!mcp) return { tools: [], proposableWrites: [], canProposeWrite: false };
    const authorize = control
      .fenceRunning(job, run)
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    const approved = yield* work
      .approvedMcp(authorize, run)
      .pipe(Effect.catchTags({ SilanWorkError: () => Effect.succeed([]) }));
    return yield* mcp.available(
      authorize,
      approved.map(({ operation }) => operation),
    );
  });

  const proposeRunMcpWrite = Effect.fn("SilanService.proposeRunMcpWrite")(function* (
    job: SilanJob,
    run: NoteRun,
    commandId: CommandId,
    input: ProposeRunMcpWriteInput,
  ): Effect.fn.Return<
    ProposeRunMcpWriteResult,
    import("@t3tools/contracts/silan/work").SilanWorkRpcError | SilanMcpError
  > {
    if (!mcp) return yield* mcpUnavailable;
    const authorize = control
      .fenceRunning(job, run)
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    const owner = yield* authorize;
    const operation = yield* mcp.resolveWrite(authorize, input.server, input.tool, input.arguments);
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const existing = yield* findMatchingMcpWork(
      sql,
      owner,
      run.conversationId,
      operation.tool,
      stableStringify(operation.arguments),
      DateTime.toEpochMillis(now),
    );
    if (existing) {
      const receipt = {
        commandId,
        environmentId: owner.environmentId,
        principalId: owner.principalId,
        targetScope: owner.ownerScope,
        operation: "proposeWork" as const,
        committedAt: IsoDateTime.make(nowIso),
        revision: existing.work.revision,
      };
      if (existing.kind === "completed") {
        return {
          work: existing.work,
          receipt,
          deduplicated: true as const,
          alreadyCompleted: true as const,
        };
      }
      if (existing.kind === "approved") {
        return {
          work: existing.work,
          receipt,
          deduplicated: true as const,
          alreadyApproved: true as const,
        };
      }
      if (existing.kind === "proposed") {
        return { work: existing.work, receipt, deduplicated: true as const };
      }
      if (existing.kind === "revoked") {
        return {
          work: existing.work,
          receipt,
          deduplicated: true as const,
          rejected: true as const,
        };
      }
    }
    return yield* work
      .propose(
        authorize,
        run,
        commandId,
        {
          title: "MCP write",
          goal: input.goal,
          askUser: true,
          ...(input.approvalReason === undefined ? {} : { approvalReason: input.approvalReason }),
          ...(input.actions === undefined ? {} : { actions: input.actions }),
          categories: ["write"],
          budget: 1,
          expiresInMinutes: 30,
          mcpOperation: operation,
        },
        { server: input.server, tool: input.tool },
      )
      .pipe(Effect.flatMap(publishWork));
  });

  return { invokeRunMcp, invokeApprovedMcpWork, runMcpTools, proposeRunMcpWrite };
}
