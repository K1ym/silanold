import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { SilanService } from "../../../silan/runtime/SilanService.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SilanMemoryToolkit } from "./tools.ts";

const botMemoryDenied = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Memory tools are only available to active Silan Bot threads.",
  });

const botReadOperation = <P, A>(
  run: (
    service: SilanService["Service"],
    scope: McpInvocationContext["Service"] & {
      readonly thread: NonNullable<McpInvocationContext["Service"]["thread"]>;
    },
    input: P,
  ) => Effect.Effect<A, OrchestratorMcpFailure>,
) =>
  McpToolAccess.readsAsCaller(
    Effect.fn("SilanMemoryMcp.botReadOperation")(function* (input: P) {
      const scope = yield* McpInvocationContext;
      if (!scope.thread || scope.silanOwner !== undefined) {
        return yield* botMemoryDenied();
      }
      const service = yield* SilanService;
      return yield* run(service, { ...scope, thread: scope.thread }, input);
    }),
  );

const botWriteOperation = <P, A>(
  run: (
    service: SilanService["Service"],
    scope: McpInvocationContext["Service"] & {
      readonly thread: NonNullable<McpInvocationContext["Service"]["thread"]>;
    },
    input: P,
  ) => Effect.Effect<A, OrchestratorMcpFailure>,
) =>
  McpToolAccess.actsAsCaller(
    Effect.fn("SilanMemoryMcp.botWriteOperation")(function* (input: P) {
      const scope = yield* McpInvocationContext;
      if (!scope.thread || scope.silanOwner !== undefined) {
        return yield* botMemoryDenied();
      }
      const service = yield* SilanService;
      return yield* run(service, { ...scope, thread: scope.thread }, input);
    }),
  );

export const layer = McpToolAccess.toLayer(SilanMemoryToolkit, {
  silan_memory_search: botReadOperation((service, scope, input) =>
    service
      .searchBotMemoryForThread(scope.environmentId, scope.thread.threadId, input)
      .pipe(Effect.mapError(botMemoryDenied)),
  ),
  silan_memory_open: botReadOperation((service, scope, input) => {
    if ((input.memoryIds === undefined || input.memoryIds.length === 0) && !input.noteObjectId) {
      return Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Provide memoryIds or noteObjectId.",
        }),
      );
    }
    return service
      .openBotMemoryForThread(scope.environmentId, scope.thread.threadId, input)
      .pipe(Effect.mapError(botMemoryDenied));
  }),
  silan_memory_propose: botWriteOperation((service, scope, input) =>
    service.proposeBotMemoryForThread(scope.environmentId, scope.thread.threadId, input).pipe(
      Effect.map((result) => ({
        memoryId: result.entry.id,
        status: result.entry.status,
        scope: result.entry.scope,
        deduplicated: result.deduplicated,
      })),
      Effect.mapError((error) =>
        error._tag === "SilanAccessDeniedError"
          ? botMemoryDenied()
          : new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
      ),
    ),
  ),
});
