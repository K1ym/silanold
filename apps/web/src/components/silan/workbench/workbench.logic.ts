import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  SILAN_WORK_MAX_REPAIR_NOTE_LENGTH,
  type SilanWork,
  type SilanWorkGitHandoff,
  type SilanWorkId,
  type SilanWorkMergeReceipt,
  type SilanWorkProgress,
} from "@t3tools/contracts/silan/work";
import { useSyncExternalStore } from "react";

import type { SilanWorkSubtab } from "../../../rightPanelStore";
import { isWorktreeAutomaticallyReleased } from "../SilanRightPanelHost.logic";
import type { WorkGateStatus } from "../SilanWorkGitHandoffPanel.logic";
import type { WorkBlindReviewStatus } from "./workValidation.logic";

export type WorkbenchTabId = "review" | "diff" | "trace" | "terminal";

let releasedWorktreeIds = new Set<string>();
let wideReviewByHostKey = new Map<string, boolean>();
const sessionListeners = new Set<() => void>();

function emitWorkbenchSessionChange(): void {
  for (const listener of sessionListeners) {
    listener();
  }
}

function subscribeWorkbenchSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function markWorktreeReleased(workId: SilanWorkId | string): void {
  if (releasedWorktreeIds.has(workId)) return;
  const next = new Set(releasedWorktreeIds);
  next.add(workId);
  releasedWorktreeIds = next;
  emitWorkbenchSessionChange();
}

export function useWorktreeReleased(
  work: Pick<SilanWork, "id" | "status" | "delegation"> | null | undefined,
): boolean {
  const marked = useSyncExternalStore(
    subscribeWorkbenchSession,
    () => (work ? releasedWorktreeIds.has(work.id) : false),
    () => false,
  );
  return marked || isWorktreeAutomaticallyReleased(work);
}

function getSilanWideReviewMode(hostRef: ScopedThreadRef): boolean {
  return wideReviewByHostKey.get(scopedThreadKey(hostRef)) === true;
}

export function setSilanWideReviewMode(hostRef: ScopedThreadRef, enabled: boolean): void {
  const key = scopedThreadKey(hostRef);
  const current = wideReviewByHostKey.get(key) === true;
  if (current === enabled) return;
  const next = new Map(wideReviewByHostKey);
  if (enabled) {
    next.set(key, true);
  } else {
    next.delete(key);
  }
  wideReviewByHostKey = next;
  emitWorkbenchSessionChange();
}

export function toggleSilanWideReviewMode(hostRef: ScopedThreadRef): boolean {
  const next = !getSilanWideReviewMode(hostRef);
  setSilanWideReviewMode(hostRef, next);
  return next;
}

export function useSilanWideReviewMode(hostRef: ScopedThreadRef): boolean {
  return useSyncExternalStore(
    subscribeWorkbenchSession,
    () => getSilanWideReviewMode(hostRef),
    () => false,
  );
}

export function mapWorkbenchTabToStoreSubtab(tab: WorkbenchTabId): SilanWorkSubtab {
  if (tab === "diff") return "diff";
  if (tab === "terminal") return "terminal";
  return "steps";
}

export function resolveDefaultWorkbenchTab(input: {
  readonly surfaceSubtab: SilanWorkSubtab | undefined;
  readonly hasGitHandoff: boolean;
  readonly running: boolean;
  readonly fileCount: number;
}): WorkbenchTabId {
  if (input.surfaceSubtab === "diff") return "diff";
  if (input.surfaceSubtab === "terminal") return "terminal";
  if (input.surfaceSubtab === "steps") {
    return input.hasGitHandoff && !input.running ? "review" : "trace";
  }
  if (input.hasGitHandoff && !input.running) return "review";
  if (!input.running && input.fileCount > 0) return "diff";
  return "trace";
}

export type WorkPipelineStepId =
  | "workspace"
  | "commit"
  | "baseline"
  | "blindReview"
  | "gate"
  | "merge";

export type WorkPipelineStepState = "done" | "ready" | "warn" | "error" | "todo";

export interface WorkPipelineStepDescriptor {
  readonly id: WorkPipelineStepId;
  readonly state: WorkPipelineStepState;
  readonly sublabel: string;
  readonly tone?: "warn" | "error" | undefined;
  readonly emphasis?: boolean | undefined;
  readonly targetTab: WorkbenchTabId;
  readonly targetAnchor?: "blind" | "gate" | "merge" | "baseline" | undefined;
}

export function deriveWorkPipelineSteps(input: {
  readonly work: SilanWork | null;
  readonly progress: SilanWorkProgress | undefined;
  readonly gitHandoff: SilanWorkGitHandoff | undefined;
  readonly mergeReceipt: SilanWorkMergeReceipt | undefined;
  readonly behindTarget: boolean;
  readonly blindReviewStatus: WorkBlindReviewStatus;
  readonly blindReviewRunning: boolean;
  readonly gateStatus: WorkGateStatus;
  readonly gateRunningPhase: string | null;
  readonly mergeAllowed: boolean;
  readonly running: boolean;
  readonly durationLabel: string | null;
}): ReadonlyArray<WorkPipelineStepDescriptor> {
  const {
    work,
    progress,
    gitHandoff,
    mergeReceipt,
    behindTarget,
    blindReviewStatus,
    blindReviewRunning,
    gateStatus,
    gateRunningPhase,
    mergeAllowed,
    running,
    durationLabel,
  } = input;
  const setupPhase = progress?.setupStatus?.phase;
  const targetBranch = mergeReceipt?.targetBranch ?? work?.baseRef ?? "main";

  const workspaceStep: WorkPipelineStepDescriptor =
    setupPhase === "failed"
      ? {
          id: "workspace",
          state: "error",
          sublabel: "failed",
          tone: "error",
          emphasis: true,
          targetTab: "trace",
        }
      : setupPhase === "ready" || gitHandoff !== undefined || mergeReceipt !== undefined
        ? {
            id: "workspace",
            state: "done",
            sublabel: durationLabel ?? "ready",
            targetTab: "trace",
          }
        : running || setupPhase === "preparing" || setupPhase === "running"
          ? {
              id: "workspace",
              state: "ready",
              sublabel: setupPhase ?? "running",
              emphasis: true,
              targetTab: "trace",
            }
          : { id: "workspace", state: "todo", sublabel: "pending", targetTab: "trace" };

  const commitStep: WorkPipelineStepDescriptor =
    gitHandoff?.collectionStatus === "failed" ||
    (work?.delegation?.status === "failed" && !gitHandoff)
      ? {
          id: "commit",
          state: "error",
          sublabel: "failed",
          tone: "error",
          emphasis: true,
          targetTab: "diff",
        }
      : gitHandoff?.dirtyWorktree
        ? {
            id: "commit",
            state: "warn",
            sublabel: `${gitHandoff.uncommittedCount} dirty`,
            tone: "warn",
            emphasis: true,
            targetTab: "diff",
          }
        : gitHandoff && (gitHandoff.aheadCount > 0 || gitHandoff.diffStat.filesChanged > 0)
          ? {
              id: "commit",
              state: "done",
              sublabel: `+${gitHandoff.diffStat.insertions}/−${gitHandoff.diffStat.deletions}`,
              targetTab: "diff",
            }
          : running
            ? {
                id: "commit",
                state: "ready",
                sublabel: `${progress?.files.length ?? 0} files`,
                targetTab: "diff",
              }
            : { id: "commit", state: "todo", sublabel: "0/0", targetTab: "diff" };

  const baselineStep: WorkPipelineStepDescriptor =
    !mergeReceipt && behindTarget
      ? {
          id: "baseline",
          state: "warn",
          sublabel: "rebase",
          tone: "warn",
          emphasis: true,
          targetTab: "review",
          targetAnchor: "baseline",
        }
      : gitHandoff || mergeReceipt
        ? {
            id: "baseline",
            state: "done",
            sublabel: targetBranch,
            targetTab: "review",
            targetAnchor: "baseline",
          }
        : {
            id: "baseline",
            state: "todo",
            sublabel: targetBranch,
            targetTab: "review",
            targetAnchor: "baseline",
          };

  const blindStep: WorkPipelineStepDescriptor = blindReviewRunning
    ? {
        id: "blindReview",
        state: "ready",
        sublabel: "running",
        emphasis: true,
        targetTab: "review",
        targetAnchor: "blind",
      }
    : blindReviewStatus.kind === "approved"
      ? {
          id: "blindReview",
          state: "done",
          sublabel: "converged",
          targetTab: "review",
          targetAnchor: "blind",
        }
      : blindReviewStatus.kind === "changesRequested"
        ? {
            id: "blindReview",
            state: "error",
            sublabel: `${blindReviewStatus.receipt.blockingFindings.length} blocking`,
            tone: "error",
            emphasis: true,
            targetTab: "review",
            targetAnchor: "blind",
          }
        : blindReviewStatus.kind === "needsDecision"
          ? {
              id: "blindReview",
              state: "warn",
              sublabel: "decide",
              tone: "warn",
              emphasis: true,
              targetTab: "review",
              targetAnchor: "blind",
            }
          : blindReviewStatus.kind === "stale"
            ? {
                id: "blindReview",
                state: "warn",
                sublabel: "stale",
                tone: "warn",
                targetTab: "review",
                targetAnchor: "blind",
              }
            : {
                id: "blindReview",
                state: "todo",
                sublabel: "optional",
                targetTab: "review",
                targetAnchor: "blind",
              };

  const gateStep: WorkPipelineStepDescriptor = gateRunningPhase
    ? {
        id: "gate",
        state: "ready",
        sublabel: gateRunningPhase,
        emphasis: true,
        targetTab: "review",
        targetAnchor: "gate",
      }
    : gateStatus.kind === "passed"
      ? {
          id: "gate",
          state: "done",
          sublabel: "passed",
          targetTab: "review",
          targetAnchor: "gate",
        }
      : gateStatus.kind === "failed"
        ? {
            id: "gate",
            state: "error",
            sublabel: `exit ${gateStatus.receipt.exitCode}`,
            tone: "error",
            emphasis: true,
            targetTab: "review",
            targetAnchor: "gate",
          }
        : gateStatus.kind === "stale"
          ? {
              id: "gate",
              state: "warn",
              sublabel: "stale",
              tone: "warn",
              emphasis: true,
              targetTab: "review",
              targetAnchor: "gate",
            }
          : {
              id: "gate",
              state: "todo",
              sublabel: "pending",
              targetTab: "review",
              targetAnchor: "gate",
            };

  const mergeStep: WorkPipelineStepDescriptor = mergeReceipt
    ? {
        id: "merge",
        state: "done",
        sublabel: "merged",
        emphasis: true,
        targetTab: "review",
        targetAnchor: "merge",
      }
    : mergeAllowed && !behindTarget
      ? {
          id: "merge",
          state: "ready",
          sublabel: "ready",
          emphasis: true,
          targetTab: "review",
          targetAnchor: "merge",
        }
      : {
          id: "merge",
          state: "todo",
          sublabel: "locked",
          targetTab: "review",
          targetAnchor: "merge",
        };

  return [workspaceStep, commitStep, baselineStep, blindStep, gateStep, mergeStep];
}

export function clampWorkReworkInstructions(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= SILAN_WORK_MAX_REPAIR_NOTE_LENGTH) {
    return trimmed.replace(/[\uD800-\uDBFF]$/u, "");
  }
  return trimmed.slice(0, SILAN_WORK_MAX_REPAIR_NOTE_LENGTH).replace(/[\uD800-\uDBFF]$/u, "");
}

export type WorkFollowUpDispatch =
  | {
      readonly kind: "steer";
      readonly attempt: number;
      readonly text: string;
    }
  | {
      readonly kind: "rework";
      readonly attempt: number;
      readonly expectedHeadCommit: string;
      readonly instructions: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason:
        | "missingWork"
        | "alreadyMerged"
        | "revoked"
        | "verifying"
        | "missingHeadCommit"
        | "readOnlyWork"
        | "emptyInput";
    };

export function resolveWorkFollowUpAction(
  work: SilanWork | null | undefined,
  rawText: string,
): WorkFollowUpDispatch {
  if (!work || !work.delegation) {
    return { kind: "unavailable", reason: "missingWork" };
  }
  if (work.status === "revoked") {
    return { kind: "unavailable", reason: "revoked" };
  }
  if (work.delegation.result?.mergeReceipt !== undefined) {
    return { kind: "unavailable", reason: "alreadyMerged" };
  }

  const { delegation } = work;
  const isLive =
    delegation.status === "starting" ||
    delegation.status === "running" ||
    delegation.status === "clarification";

  const trimmed = rawText.trim();
  if (isLive) {
    const sanitized = trimmed.replace(/^\/+/u, "").trim();
    if (sanitized.length === 0) {
      return { kind: "unavailable", reason: "emptyInput" };
    }
    return {
      kind: "steer",
      attempt: delegation.attempt,
      text: sanitized.slice(0, 8_000).replace(/[\uD800-\uDBFF]$/u, ""),
    };
  }

  if (delegation.status === "needsVerification") {
    return { kind: "unavailable", reason: "verifying" };
  }
  if (!work.categories.includes("write") || work.resource.kind !== "projectWorktree") {
    return { kind: "unavailable", reason: "readOnlyWork" };
  }
  const headCommit = delegation.result?.gitHandoff?.headCommit;
  if (!headCommit || !/^[a-f0-9]{40}$/u.test(headCommit)) {
    return { kind: "unavailable", reason: "missingHeadCommit" };
  }
  if (trimmed.length === 0) {
    return { kind: "unavailable", reason: "emptyInput" };
  }
  return {
    kind: "rework",
    attempt: delegation.attempt,
    expectedHeadCommit: headCommit,
    instructions: clampWorkReworkInstructions(trimmed),
  };
}
