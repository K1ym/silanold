import type { ProjectId } from "@t3tools/contracts";
import type { SilanBotDecision, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";

import { isWorkResultReviewable } from "../../components/silan/SilanWorkGitHandoffPanel.logic";
import type { SilanSpaceStatus } from "./silanSpaces.logic";

export function zeroProgressDeadline(
  work: SilanWork,
  progress = work.delegation?.progress,
): number | null {
  const run = work.delegation;
  if (
    !run ||
    (run.status !== "starting" && run.status !== "running") ||
    progress?.files.length ||
    progress?.steps?.length ||
    progress?.tests?.total ||
    progress?.recentActivities?.length ||
    progress?.activeActivity ||
    progress?.latestThoughtSummary ||
    progress?.liveUsage?.outputTokens
  )
    return null;
  const start = Date.parse(run.requestedAt);
  return Number.isFinite(start) ? start + 60_000 : null;
}

export interface SpaceLiveWorksPartition {
  readonly running: ReadonlyArray<SilanWork>;
  readonly attention: ReadonlyArray<SilanWork>;
  readonly recentlyMergedOrDone: ReadonlyArray<SilanWork>;
}

function workTimestampMs(work: SilanWork): number {
  const raw =
    work.delegation?.result?.mergeReceipt?.mergedAt ??
    work.delegation?.result?.verification?.at ??
    work.delegation?.finishedAt ??
    work.delegation?.startedAt ??
    work.delegation?.requestedAt ??
    work.approval?.at ??
    work.expiresAt;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function partitionSpaceLiveWorks(
  works: ReadonlyArray<SilanWork>,
  nowMs: number,
): SpaceLiveWorksPartition {
  const running: SilanWork[] = [];
  const attention: SilanWork[] = [];
  const done: SilanWork[] = [];

  for (const work of works) {
    if (work.status === "revoked") continue;
    const expiredProposal = work.status === "proposed" && Date.parse(work.expiresAt) <= nowMs;
    const execStatus = work.delegation?.status;
    const result = work.delegation?.result;
    const reviewable = isWorkResultReviewable(work);
    const queuedAutoStart =
      work.status === "approved" &&
      !expiredProposal &&
      work.delegation === undefined &&
      work.approval?.autoStart?.status === "queued_to_start";
    const blockedAutoStart =
      work.status === "approved" &&
      !expiredProposal &&
      work.delegation === undefined &&
      work.approval?.autoStart?.status === "blocked";

    if (execStatus === "starting" || execStatus === "running" || queuedAutoStart) {
      running.push(work);
      continue;
    }

    if (result?.mergeReceipt) {
      done.push(work);
      continue;
    }
    if (
      (result?.gitHandoff && result.status === "userAccepted") ||
      (work.status === "proposed" && !expiredProposal) ||
      execStatus === "clarification" ||
      execStatus === "failed" ||
      execStatus === "needsVerification" ||
      result?.status === "verificationFailed" ||
      result?.status === "boundaryViolation" ||
      blockedAutoStart ||
      reviewable.canAccept ||
      reviewable.canReject
    ) {
      attention.push(work);
      continue;
    }

    if (
      work.status === "completed" ||
      result?.status === "userAccepted" ||
      result?.status === "executed"
    ) {
      done.push(work);
    }
  }

  const byNewest = (a: SilanWork, b: SilanWork) => workTimestampMs(b) - workTimestampMs(a);
  running.sort(byNewest);
  attention.sort(byNewest);
  done.sort(byNewest);

  return {
    running,
    attention,
    recentlyMergedOrDone: done.slice(0, 5),
  };
}

export function resolveSilanSpaceRingState(input: {
  readonly status: SilanSpaceStatus;
  readonly spaceId: SilanSpaceId;
  readonly mountProjectIds: ReadonlyArray<ProjectId>;
  readonly spaceBots: ReadonlyArray<SilanBotRosterEntry>;
  readonly pendingDecisions: ReadonlyArray<SilanBotDecision>;
  readonly liveWorks: SpaceLiveWorksPartition;
  readonly pendingCredentialRequests: ReadonlyArray<SilanCredentialRequestRecord>;
}): "idle" | "work" | "wait" {
  if (input.status === "completed" || input.status === "abandoned") {
    return "idle";
  }
  if (input.pendingCredentialRequests.length > 0 || input.liveWorks.attention.length > 0) {
    return "wait";
  }
  const spaceBotIds = new Set(input.spaceBots.map((bot) => bot.id));
  const mountProjectSet = new Set(input.mountProjectIds);
  const hasPendingDecision = input.pendingDecisions.some(
    (decision) =>
      decision.verdict === "pendingUser" &&
      (spaceBotIds.has(decision.botId) ||
        (decision.projectId !== null && mountProjectSet.has(decision.projectId))),
  );
  if (hasPendingDecision || input.spaceBots.some((bot) => bot.activity.state === "needsYou")) {
    return "wait";
  }
  if (
    input.liveWorks.running.length > 0 ||
    input.spaceBots.some(
      (bot) => bot.activity.state === "working" || bot.activity.state === "thinking",
    )
  ) {
    return "work";
  }
  return "idle";
}

export type SpaceWorkRowStatus =
  | "acceptedPendingMerge"
  | "acceptedNoCommit"
  | "awaitingApproval"
  | "waitingForAnswer"
  | "needsAttention"
  | "readyToMerge"
  | "awaitingAcceptance";

/** The one status a Space work row shows; it follows the work's real state, never "done" early. */
export function resolveSpaceWorkRowStatus(
  work: Pick<SilanWork, "status" | "delegation">,
  input: { readonly isFailed: boolean; readonly canQuickFastForward: boolean },
): SpaceWorkRowStatus {
  const result = work.delegation?.result;
  const accepted = result?.status === "userAccepted" || work.status === "completed";
  if (accepted && result?.mergeReceipt === undefined) {
    return result?.gitHandoff ? "acceptedPendingMerge" : "acceptedNoCommit";
  }
  if (work.status === "proposed") return "awaitingApproval";
  if (work.delegation?.status === "clarification") return "waitingForAnswer";
  if (input.isFailed) return "needsAttention";
  if (input.canQuickFastForward) return "readyToMerge";
  return "awaitingAcceptance";
}

/** A finished Git task that was accepted but never reached the main branch. */
export function isAcceptedButUnmerged(work: Pick<SilanWork, "status" | "delegation" | "resource">) {
  const result = work.delegation?.result;
  const accepted = result?.status === "userAccepted" || work.status === "completed";
  return (
    accepted &&
    result?.mergeReceipt === undefined &&
    (result?.gitHandoff !== undefined || work.resource.kind === "projectWorktree")
  );
}
