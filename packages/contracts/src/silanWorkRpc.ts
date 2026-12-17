import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { SILAN_WS_METHODS } from "./silan/protocol.ts";
import {
  SilanCancelWorkInput,
  SilanCleanupWorktreeInput,
  SilanCleanupWorktreeResult,
  SilanDecideWorkBlindReviewInput,
  SilanDecideWorkInput,
  SilanDecideWorkResult,
  SilanListWorkFileSnapshotsInput,
  SilanListWorkFileSnapshotsResult,
  SilanListWorkInput,
  SilanListWorkResult,
  SilanMergeWorkFastForwardInput,
  SilanMergeWorkFastForwardResult,
  SilanReadWorkDiffInput,
  SilanReadWorkDiffResult,
  SilanRebaseWorkInput,
  SilanRebaseWorkResult,
  SilanReleaseWorktreeInput,
  SilanReleaseWorktreeResult,
  SilanRequestWorkReworkInput,
  SilanRestoreWorkFilesInput,
  SilanRestoreWorkFilesResult,
  SilanRunWorkEvalInput,
  SilanRunWorkGateRequest,
  SilanRunWorkGateResponse,
  SilanStartWorkBlindReviewInput,
  SilanStartWorkInput,
  SilanSteerWorkInput,
  SilanSteerWorkResult,
  SilanWork,
  SilanWorkAttemptInput,
  SilanWorkRpcError,
  SilanWorkValidationStatus,
  SilanWorkValidationTarget,
} from "./silan/work.ts";

const WsSilanListWorkRpc = Rpc.make(SILAN_WS_METHODS.silanListWork, {
  payload: SilanListWorkInput,
  success: SilanListWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanApproveWorkRpc = Rpc.make(SILAN_WS_METHODS.silanApproveWork, {
  payload: SilanDecideWorkInput,
  success: SilanDecideWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanRevokeWorkRpc = Rpc.make(SILAN_WS_METHODS.silanRevokeWork, {
  payload: SilanDecideWorkInput,
  success: SilanDecideWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanStartWorkRpc = Rpc.make(SILAN_WS_METHODS.silanStartWork, {
  payload: SilanStartWorkInput,
  success: SilanDecideWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanCancelWorkRpc = Rpc.make(SILAN_WS_METHODS.silanCancelWork, {
  payload: SilanCancelWorkInput,
  success: SilanDecideWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanAcceptWorkRpc = Rpc.make(SILAN_WS_METHODS.silanAcceptWork, {
  payload: SilanWorkAttemptInput,
  success: SilanDecideWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanRejectWorkRpc = Rpc.make(SILAN_WS_METHODS.silanRejectWork, {
  payload: SilanWorkAttemptInput,
  success: SilanDecideWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanListWorkFileSnapshotsRpc = Rpc.make(SILAN_WS_METHODS.silanListWorkFileSnapshots, {
  payload: SilanListWorkFileSnapshotsInput,
  success: SilanListWorkFileSnapshotsResult,
  error: SilanWorkRpcError,
});

const WsSilanRestoreWorkFilesRpc = Rpc.make(SILAN_WS_METHODS.silanRestoreWorkFiles, {
  payload: SilanRestoreWorkFilesInput,
  success: SilanRestoreWorkFilesResult,
  error: SilanWorkRpcError,
});

const WsSilanReadWorkDiffRpc = Rpc.make(SILAN_WS_METHODS.silanReadWorkDiff, {
  payload: SilanReadWorkDiffInput,
  success: SilanReadWorkDiffResult,
  error: SilanWorkRpcError,
});

const WsSilanRebaseWorkRpc = Rpc.make(SILAN_WS_METHODS.silanRebaseWork, {
  payload: SilanRebaseWorkInput,
  success: SilanRebaseWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanMergeWorkFastForwardRpc = Rpc.make(SILAN_WS_METHODS.silanMergeWorkFastForward, {
  payload: SilanMergeWorkFastForwardInput,
  success: SilanMergeWorkFastForwardResult,
  error: SilanWorkRpcError,
});

const WsSilanSteerWorkRpc = Rpc.make(SILAN_WS_METHODS.silanSteerWork, {
  payload: SilanSteerWorkInput,
  success: SilanSteerWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanRequestWorkReworkRpc = Rpc.make(SILAN_WS_METHODS.silanRequestWorkRework, {
  payload: SilanRequestWorkReworkInput,
  success: SilanDecideWorkResult,
  error: SilanWorkRpcError,
});

const WsSilanReleaseWorktreeRpc = Rpc.make(SILAN_WS_METHODS.silanReleaseWorktree, {
  payload: SilanReleaseWorktreeInput,
  success: SilanReleaseWorktreeResult,
  error: SilanWorkRpcError,
});

const WsSilanCleanupWorktreeRpc = Rpc.make(SILAN_WS_METHODS.silanCleanupWorktree, {
  payload: SilanCleanupWorktreeInput,
  success: SilanCleanupWorktreeResult,
  error: SilanWorkRpcError,
});

const WsSilanRunWorkEvalRpc = Rpc.make(SILAN_WS_METHODS.silanRunWorkEval, {
  payload: SilanRunWorkEvalInput,
  success: SilanWorkValidationStatus,
  error: SilanWorkRpcError,
});

const WsSilanGetWorkValidationStatusRpc = Rpc.make(SILAN_WS_METHODS.silanGetWorkValidationStatus, {
  payload: SilanWorkValidationTarget,
  success: SilanWorkValidationStatus,
  error: SilanWorkRpcError,
});

const WsSilanCancelWorkValidationRpc = Rpc.make(SILAN_WS_METHODS.silanCancelWorkValidation, {
  payload: SilanWorkValidationTarget,
  success: SilanWorkValidationStatus,
  error: SilanWorkRpcError,
});

const WsSilanStartWorkBlindReviewRpc = Rpc.make(SILAN_WS_METHODS.silanStartWorkBlindReview, {
  payload: SilanStartWorkBlindReviewInput,
  success: SilanWorkValidationStatus,
  error: SilanWorkRpcError,
});

const WsSilanDecideWorkBlindReviewRpc = Rpc.make(SILAN_WS_METHODS.silanDecideWorkBlindReview, {
  payload: SilanDecideWorkBlindReviewInput,
  success: SilanWork,
  error: SilanWorkRpcError,
});

const WsSilanRunWorkGateRpc = Rpc.make(SILAN_WS_METHODS.silanRunWorkGate, {
  payload: SilanRunWorkGateRequest,
  success: SilanRunWorkGateResponse,
  error: SilanWorkRpcError,
});

export const WsSilanWorkRpcGroup = RpcGroup.make(
  WsSilanListWorkRpc,
  WsSilanApproveWorkRpc,
  WsSilanRevokeWorkRpc,
  WsSilanStartWorkRpc,
  WsSilanCancelWorkRpc,
  WsSilanAcceptWorkRpc,
  WsSilanRejectWorkRpc,
  WsSilanListWorkFileSnapshotsRpc,
  WsSilanRestoreWorkFilesRpc,
  WsSilanReadWorkDiffRpc,
  WsSilanRebaseWorkRpc,
  WsSilanMergeWorkFastForwardRpc,
  WsSilanSteerWorkRpc,
  WsSilanRequestWorkReworkRpc,
  WsSilanReleaseWorktreeRpc,
  WsSilanCleanupWorktreeRpc,
  WsSilanRunWorkEvalRpc,
  WsSilanGetWorkValidationStatusRpc,
  WsSilanCancelWorkValidationRpc,
  WsSilanStartWorkBlindReviewRpc,
  WsSilanDecideWorkBlindReviewRpc,
  WsSilanRunWorkGateRpc,
);
