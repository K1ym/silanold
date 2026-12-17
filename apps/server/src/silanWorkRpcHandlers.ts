import type * as RpcGroup from "effect/rpc/RpcGroup";
import { WS_METHODS, type WsSilanWorkRpcGroup } from "@t3tools/contracts";

import type { AuthenticatedSession } from "./auth/EnvironmentAuth.ts";
import type { SilanService } from "./silan/runtime/SilanService.ts";

export function silanWorkRpcHandlers(
  silan: Pick<
    SilanService["Service"],
    | "listWork"
    | "approveWork"
    | "revokeWork"
    | "startWork"
    | "cancelWork"
    | "acceptWork"
    | "rejectWork"
    | "listWorkFileSnapshots"
    | "restoreWorkFiles"
    | "readWorkDiff"
    | "rebaseWork"
    | "mergeWorkFastForward"
    | "runWorkGate"
    | "steerWork"
    | "requestWorkRework"
    | "releaseWorktree"
    | "cleanupWorktree"
    | "runWorkEval"
    | "getWorkValidationStatus"
    | "cancelWorkValidation"
    | "startWorkBlindReview"
    | "decideWorkBlindReview"
  >,
  session: AuthenticatedSession,
) {
  return {
    [WS_METHODS.silanListWork]: (input) => silan.listWork(session, input),
    [WS_METHODS.silanApproveWork]: (input) => silan.approveWork(session, input),
    [WS_METHODS.silanRevokeWork]: (input) => silan.revokeWork(session, input),
    [WS_METHODS.silanStartWork]: (input) => silan.startWork(session, input),
    [WS_METHODS.silanCancelWork]: (input) => silan.cancelWork(session, input),
    [WS_METHODS.silanAcceptWork]: (input) => silan.acceptWork(session, input),
    [WS_METHODS.silanRejectWork]: (input) => silan.rejectWork(session, input),
    [WS_METHODS.silanListWorkFileSnapshots]: (input) => silan.listWorkFileSnapshots(session, input),
    [WS_METHODS.silanRestoreWorkFiles]: (input) => silan.restoreWorkFiles(session, input),
    [WS_METHODS.silanReadWorkDiff]: (input) => silan.readWorkDiff(session, input),
    [WS_METHODS.silanRebaseWork]: (input) => silan.rebaseWork(session, input),
    [WS_METHODS.silanMergeWorkFastForward]: (input) => silan.mergeWorkFastForward(session, input),
    [WS_METHODS.silanRunWorkGate]: (input) => silan.runWorkGate(session, input),
    [WS_METHODS.silanSteerWork]: (input) => silan.steerWork(session, input),
    [WS_METHODS.silanRequestWorkRework]: (input) => silan.requestWorkRework(session, input),
    [WS_METHODS.silanReleaseWorktree]: (input) => silan.releaseWorktree(session, input),
    [WS_METHODS.silanCleanupWorktree]: (input) => silan.cleanupWorktree(session, input),
    [WS_METHODS.silanRunWorkEval]: (input) => silan.runWorkEval(session, input),
    [WS_METHODS.silanGetWorkValidationStatus]: (input) =>
      silan.getWorkValidationStatus(session, input),
    [WS_METHODS.silanCancelWorkValidation]: (input) => silan.cancelWorkValidation(session, input),
    [WS_METHODS.silanStartWorkBlindReview]: (input) => silan.startWorkBlindReview(session, input),
    [WS_METHODS.silanDecideWorkBlindReview]: (input) => silan.decideWorkBlindReview(session, input),
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof WsSilanWorkRpcGroup>>;
}
