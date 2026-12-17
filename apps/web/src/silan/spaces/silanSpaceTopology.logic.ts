import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";

import {
  isWorkResultReviewable,
  resolveWorkGateStatus,
  shortGitSha,
} from "../../components/silan/SilanWorkGitHandoffPanel.logic";

const DAY_MS = 86_400_000;
const WORK_MOUNT_SPEC_PREFIX = "work-mount-spec:";

export type SpaceWaveSegmentState = "merged" | "merged-moss" | "running" | "rebase" | "idle";

export interface SpaceThroughputBar {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly count: number;
  readonly tone: "silver" | "slate" | "ink";
}

export interface SpaceCommandMetrics {
  readonly wave: {
    readonly completedCount: number;
    readonly acceptedPendingCount: number;
    /** Finished tasks whose result still waits for the user's acceptance. */
    readonly awaitingAcceptanceCount: number;
    /** Proposals and questions waiting on the user. */
    readonly awaitingDecisionCount: number;
    readonly totalCount: number;
    readonly readyToMergeCount: number;
    readonly runningCount: number;
    readonly needsRebaseCount: number;
    readonly segments: ReadonlyArray<SpaceWaveSegmentState>;
  };
  readonly posture: {
    readonly runningCount: number;
    readonly pendingConfirmationCount: number;
    readonly needsRebaseOrIssueCount: number;
  };
  readonly throughput: {
    readonly total7d: number;
    readonly dailyCounts: ReadonlyArray<number>;
    readonly bars: ReadonlyArray<SpaceThroughputBar>;
    readonly gateFirstPassPercent: number | null;
  };
}

export interface SpaceWorkSpecSnapshot {
  readonly sha256: string;
  readonly shortFingerprint: string;
  readonly label: string | null;
  readonly headCommit: string | null;
}

export interface SpaceTopologyMountInput {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly isDefault: boolean;
  readonly missing: boolean;
  readonly isRepo: boolean;
  readonly branchName: string | null;
  readonly headCommit?: string | null;
}

export type SpaceTopologyLaneKind = "readyToMerge" | "running" | "needsRebase" | "merged";

export interface SpaceTopologyCommitAnchor {
  readonly sha: string;
  readonly shortSha: string;
  readonly x: number;
  readonly isHead: boolean;
}

export interface SpaceTopologyLane {
  readonly workId: SilanWorkId;
  readonly filterKey: string;
  readonly workTitle: string;
  readonly branchLabel: string;
  readonly kind: SpaceTopologyLaneKind;
  readonly y: number;
  readonly baseX: number;
  readonly nodeX: number;
  readonly returnX: number | null;
  readonly insertions: number;
  readonly deletions: number;
  readonly attempt: number | null;
  readonly progressSummary: string | null;
  readonly mergedShortSha: string | null;
  readonly targetBranch: string;
  readonly canFastForwardMerge: boolean;
  readonly canRebase: boolean;
  readonly specSnapshot: SpaceWorkSpecSnapshot | null;
}

export interface SpaceTopologySecondaryRail {
  readonly filterKey: string;
  readonly title: string;
  readonly branchLabel: string;
  readonly headShortSha: string | null;
  readonly y: number;
  readonly endX: number;
  readonly arrowX: number;
  readonly arrowTargetY: number;
  readonly snapshot: SpaceWorkSpecSnapshot | null;
}

export interface SpaceGitTopologyModel {
  readonly viewBoxWidth: number;
  readonly viewBoxHeight: number;
  readonly primaryTitle: string;
  readonly primaryBranch: string;
  readonly trunkY: number;
  readonly trunkStartX: number;
  readonly trunkSolidEndX: number;
  readonly anchors: ReadonlyArray<SpaceTopologyCommitAnchor>;
  readonly lanes: ReadonlyArray<SpaceTopologyLane>;
  readonly secondaryRail: SpaceTopologySecondaryRail | null;
}

interface RawMountSpecProvenanceEntry {
  readonly name?: string | null;
  readonly label?: string | null;
  readonly workspaceRoot?: string | null;
  readonly headCommit?: string | null;
  readonly sha256?: string | null;
  readonly digest?: string | null;
  readonly source?: {
    readonly relativePath?: string | null;
  } | null;
}

export function shortSha256Fingerprint(sha256: string): string {
  const trimmed = sha256.trim();
  if (trimmed.length <= 10) return trimmed;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export function extractWorkSpecSnapshots(work: SilanWork): ReadonlyArray<SpaceWorkSpecSnapshot> {
  const seen = new Set<string>();
  const snapshots: SpaceWorkSpecSnapshot[] = [];

  for (const item of work.inputs) {
    if (
      item.source.kind === "material" &&
      item.source.materialId.startsWith(WORK_MOUNT_SPEC_PREFIX)
    ) {
      const digest = item.digest.trim();
      if (!digest || seen.has(digest)) continue;
      seen.add(digest);
      snapshots.push({
        sha256: digest,
        shortFingerprint: shortSha256Fingerprint(digest),
        label: item.name.trim() || item.file.trim() || null,
        headCommit: null,
      });
    }
  }

  const rawProvenance = (
    work as { readonly mountSpecProvenance?: ReadonlyArray<RawMountSpecProvenanceEntry> }
  ).mountSpecProvenance;
  if (Array.isArray(rawProvenance)) {
    for (const entry of rawProvenance) {
      const digest = (entry.sha256 ?? entry.digest ?? "").trim();
      if (!digest || seen.has(digest)) continue;
      seen.add(digest);
      snapshots.push({
        sha256: digest,
        shortFingerprint: shortSha256Fingerprint(digest),
        label:
          entry.name?.trim() ||
          entry.source?.relativePath?.trim() ||
          entry.label?.trim() ||
          entry.workspaceRoot?.trim() ||
          null,
        headCommit: entry.headCommit?.trim() || null,
      });
    }
  }

  return snapshots;
}

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isWorkRunningOrQueued(
  work: SilanWork,
  runningValidationWorkIds?: ReadonlySet<SilanWorkId>,
): boolean {
  const execStatus = work.delegation?.status;
  if (execStatus === "starting" || execStatus === "running") return true;
  if (runningValidationWorkIds?.has(work.id)) return true;
  return (
    work.status === "approved" &&
    work.delegation === undefined &&
    work.approval?.autoStart?.status === "queued_to_start"
  );
}

function isWorkBehindOrNeedsRebase(work: SilanWork, latestHeadCommit: string | null): boolean {
  const result = work.delegation?.result;
  if (!result || result.mergeReceipt !== undefined) return false;
  const gitHandoff = result.gitHandoff;
  if (!gitHandoff) return false;
  if (gitHandoff.dirtyWorktree || gitHandoff.collectionStatus === "failed") return true;
  const gateStatus = resolveWorkGateStatus(gitHandoff, result.verification?.gateReceipts);
  if (gateStatus.kind === "stale" || gateStatus.kind === "failed") return true;
  if (latestHeadCommit && gitHandoff.baseCommit && gitHandoff.baseCommit !== latestHeadCommit) {
    return true;
  }
  return false;
}

function buildWaveSegments(input: {
  readonly completedCount: number;
  readonly readyToMergeCount: number;
  readonly runningCount: number;
  readonly needsRebaseCount: number;
}): ReadonlyArray<SpaceWaveSegmentState> {
  const SLOTS = 8;
  const total =
    input.completedCount + input.readyToMergeCount + input.runningCount + input.needsRebaseCount;
  if (total <= 0) {
    return Array.from({ length: SLOTS }, () => "idle");
  }

  const counts = [
    { key: "merged" as const, count: input.completedCount },
    { key: "merged-moss" as const, count: input.readyToMergeCount },
    { key: "running" as const, count: input.runningCount },
    { key: "rebase" as const, count: input.needsRebaseCount },
  ].filter((entry) => entry.count > 0);

  let allocated = counts.map((entry) => ({
    key: entry.key,
    slots: Math.max(1, Math.round((entry.count / total) * SLOTS)),
  }));
  let sum = allocated.reduce((acc, item) => acc + item.slots, 0);
  while (sum > SLOTS) {
    const widest = allocated.reduce((best, cur) => (cur.slots > best.slots ? cur : best));
    if (widest.slots <= 1) break;
    allocated = allocated.map((item) =>
      item === widest ? { ...item, slots: item.slots - 1 } : item,
    );
    sum -= 1;
  }
  while (sum < SLOTS && allocated.length > 0) {
    allocated = allocated.map((item, index) =>
      index === 0 ? { ...item, slots: item.slots + 1 } : item,
    );
    sum += 1;
  }

  const segments: SpaceWaveSegmentState[] = [];
  for (const item of allocated) {
    for (let i = 0; i < item.slots && segments.length < SLOTS; i += 1) {
      segments.push(item.key);
    }
  }
  if (input.readyToMergeCount === 0 && input.completedCount > 0 && segments.includes("merged")) {
    const lastMergedIdx = segments.lastIndexOf("merged");
    if (lastMergedIdx >= 0) segments[lastMergedIdx] = "merged-moss";
  }
  while (segments.length < SLOTS) segments.push("idle");
  return segments;
}

export function computeSpaceCommandMetrics(input: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly pendingDecisionCount?: number;
  readonly runningValidationWorkIds?: ReadonlySet<SilanWorkId>;
  readonly primaryHeadCommit?: string | null;
  readonly nowMs: number;
}): SpaceCommandMetrics {
  const validWorks = input.works.filter((work) => work.status !== "revoked");
  const latestMergedCommit =
    input.primaryHeadCommit ??
    validWorks.find((w) => w.delegation?.result?.mergeReceipt !== undefined)?.delegation?.result
      ?.mergeReceipt?.mergedCommit ??
    null;

  let acceptedPendingCount = 0;
  let awaitingAcceptanceCount = 0;
  let awaitingDecisionCount = 0;
  let completedCount = 0;
  let readyToMergeCount = 0;
  let runningCount = 0;
  let pendingWorkConfirmations = 0;
  let needsRebaseOrIssueCount = 0;

  let gatedTotal = 0;
  let gatedPassed = 0;
  const dailyCounts = [0, 0, 0, 0, 0, 0, 0];

  for (const work of validWorks) {
    const expiredProposal = work.status === "proposed" && parseIsoMs(work.expiresAt) <= input.nowMs;
    if (expiredProposal) continue;

    const execStatus = work.delegation?.status;
    const result = work.delegation?.result;
    const gitHandoff = result?.gitHandoff;
    const gateReceipts = result?.verification?.gateReceipts;
    if (gateReceipts && gateReceipts.length > 0) {
      gatedTotal += 1;
      const ordered = [...gateReceipts].toSorted((a, b) => parseIsoMs(b.at) - parseIsoMs(a.at));
      if (ordered[0]?.allPassed) gatedPassed += 1;
    }

    if (gitHandoff && result?.status === "userAccepted" && !result.mergeReceipt) {
      acceptedPendingCount += 1;
      pendingWorkConfirmations += 1;
      continue;
    }
    if (result?.mergeReceipt) {
      const deliveredAt = parseIsoMs(result.mergeReceipt.mergedAt);
      const ageMs = Math.max(0, input.nowMs - deliveredAt);
      if (deliveredAt > 0 && ageMs < 7 * DAY_MS) {
        const daysAgo = Math.min(6, Math.floor(ageMs / DAY_MS));
        const bucketIdx = 6 - daysAgo;
        dailyCounts[bucketIdx] = (dailyCounts[bucketIdx] ?? 0) + 1;
        completedCount += 1;
      } else if (deliveredAt === 0) {
        completedCount += 1;
      }
      continue;
    }

    if (isWorkRunningOrQueued(work, input.runningValidationWorkIds)) {
      runningCount += 1;
      continue;
    }

    if (work.status === "proposed" || execStatus === "clarification") {
      awaitingDecisionCount += 1;
      pendingWorkConfirmations += 1;
      continue;
    }

    const behindOrRebase = isWorkBehindOrNeedsRebase(work, latestMergedCommit);
    const hasFailure =
      execStatus === "failed" ||
      execStatus === "needsVerification" ||
      result?.status === "verificationFailed" ||
      result?.status === "boundaryViolation" ||
      work.approval?.autoStart?.status === "blocked";

    if (behindOrRebase || hasFailure) {
      needsRebaseOrIssueCount += 1;
      continue;
    }

    if (gitHandoff) {
      const gateStatus = resolveWorkGateStatus(gitHandoff, gateReceipts);
      if (gateStatus.kind === "passed" && !gitHandoff.dirtyWorktree) {
        readyToMergeCount += 1;
        pendingWorkConfirmations += 1;
        continue;
      }
    }

    // A finished result the user has not accepted yet is "awaiting acceptance", never done.
    const reviewable = isWorkResultReviewable(work);
    if (reviewable.canAccept || reviewable.canReject) {
      awaitingAcceptanceCount += 1;
      pendingWorkConfirmations += 1;
      continue;
    }

    const accepted = result?.status === "userAccepted" || work.status === "completed";
    const isGitWork = gitHandoff !== undefined || work.resource.kind === "projectWorktree";
    if (accepted && isGitWork) {
      // Accepted on a branch but not in main yet (possibly without any commit): still outstanding.
      acceptedPendingCount += 1;
      pendingWorkConfirmations += 1;
      continue;
    }

    if (gitHandoff && (result?.status === "verified" || result?.status === "executed")) {
      readyToMergeCount += 1;
      pendingWorkConfirmations += 1;
    }
  }

  const totalWaveCount =
    completedCount +
    readyToMergeCount +
    runningCount +
    needsRebaseOrIssueCount +
    pendingWorkConfirmations -
    readyToMergeCount;
  const normalizedWaveTotal = Math.max(
    completedCount + readyToMergeCount + runningCount + needsRebaseOrIssueCount,
    totalWaveCount,
  );

  const maxDaily = Math.max(1, ...dailyCounts);
  const BAR_X = [1, 11.5, 22, 32.5, 43, 53.5, 64];
  const bars: SpaceThroughputBar[] = dailyCounts.map((count, index) => {
    const height = count === 0 ? 3 : Math.max(5, Math.round((count / maxDaily) * 22));
    const tone: SpaceThroughputBar["tone"] =
      index === 6 && count > 0 ? "ink" : index === 5 && count > 0 ? "slate" : "silver";
    return {
      index,
      x: BAR_X[index] ?? index * 10.5 + 1,
      y: 25 - height,
      width: 7,
      height,
      count,
      tone,
    };
  });

  return {
    wave: {
      completedCount,
      acceptedPendingCount,
      awaitingAcceptanceCount,
      awaitingDecisionCount,
      totalCount: normalizedWaveTotal,
      readyToMergeCount,
      runningCount,
      needsRebaseCount: needsRebaseOrIssueCount,
      segments: buildWaveSegments({
        completedCount,
        readyToMergeCount,
        runningCount,
        needsRebaseCount: needsRebaseOrIssueCount,
      }),
    },
    posture: {
      runningCount,
      pendingConfirmationCount: pendingWorkConfirmations + (input.pendingDecisionCount ?? 0),
      needsRebaseOrIssueCount,
    },
    throughput: {
      total7d: dailyCounts.reduce((acc, value) => acc + value, 0),
      dailyCounts,
      bars,
      gateFirstPassPercent: gatedTotal > 0 ? Math.round((gatedPassed / gatedTotal) * 100) : null,
    },
  };
}

function summarizeLiveProgress(progress: SilanWorkProgress | undefined): string | null {
  const runningStep = progress?.steps?.find((step) => step.status === "running");
  if (runningStep?.text.trim()) {
    return runningStep.text.trim().slice(0, 28);
  }
  if (progress?.tests && progress.tests.total > 0) {
    return `${progress.tests.passed}/${progress.tests.total}`;
  }
  // File counts and queue state are already shown elsewhere; this caption stays language-neutral.
  return null;
}

export function buildSpaceGitTopology(input: {
  readonly mounts: ReadonlyArray<SpaceTopologyMountInput>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly workProgressById?: ReadonlyMap<SilanWorkId, SilanWorkProgress>;
  readonly runningValidationWorkIds?: ReadonlySet<SilanWorkId>;
  readonly nowMs: number;
}): SpaceGitTopologyModel | null {
  const activeMounts = input.mounts.filter((m) => !m.missing);
  if (activeMounts.length === 0) return null;

  const primaryMount =
    activeMounts.find((m) => m.isDefault && m.isRepo) ??
    activeMounts.find((m) => m.isRepo) ??
    activeMounts[0]!;

  const candidateWorks = input.works.filter((work) => {
    if (work.status === "revoked") return false;
    if (work.status === "proposed" && parseIsoMs(work.expiresAt) <= input.nowMs) return false;
    const hasGit =
      work.delegation?.result?.gitHandoff !== undefined ||
      work.delegation?.result?.mergeReceipt !== undefined;
    const running = isWorkRunningOrQueued(work, input.runningValidationWorkIds);
    const failed =
      work.delegation?.status === "failed" ||
      work.delegation?.result?.status === "verificationFailed";
    return hasGit || running || failed || extractWorkSpecSnapshots(work).length > 0;
  });

  if (!primaryMount.isRepo && candidateWorks.length === 0) return null;
  if (candidateWorks.length === 0) return null;

  const latestMerged = candidateWorks.find((w) => w.delegation?.result?.mergeReceipt !== undefined);
  const headCommit =
    primaryMount.headCommit?.trim() ||
    latestMerged?.delegation?.result?.mergeReceipt?.mergedCommit ||
    candidateWorks.find((w) => w.delegation?.result?.gitHandoff?.baseCommit)?.delegation?.result
      ?.gitHandoff?.baseCommit ||
    null;

  const commitShas: string[] = [];
  for (const work of candidateWorks) {
    const base = work.delegation?.result?.gitHandoff?.baseCommit;
    if (base && base !== headCommit && !commitShas.includes(base)) {
      commitShas.push(base);
    }
  }
  const priorShas = commitShas.slice(0, 3);
  const orderedShas = headCommit ? [...priorShas, headCommit] : priorShas;

  const ANCHOR_XS = [98, 145, 192, 238];
  const anchorStartOffset = Math.max(0, ANCHOR_XS.length - Math.max(1, orderedShas.length));
  const anchors: SpaceTopologyCommitAnchor[] =
    orderedShas.length > 0
      ? orderedShas.map((sha, index) => ({
          sha,
          shortSha: shortGitSha(sha),
          x: ANCHOR_XS[anchorStartOffset + index] ?? 238,
          isHead: index === orderedShas.length - 1,
        }))
      : [{ sha: "HEAD", shortSha: primaryMount.branchName ?? "HEAD", x: 238, isHead: true }];

  const headAnchorX = anchors.at(-1)?.x ?? 238;
  const anchorXBySha = new Map(anchors.map((a) => [a.sha, a.x] as const));

  const prioritized = [...candidateWorks]
    .toSorted((left, right) => {
      const rank = (w: SilanWork): number => {
        if (isWorkRunningOrQueued(w, input.runningValidationWorkIds)) return 1;
        if (isWorkBehindOrNeedsRebase(w, headCommit)) return 2;
        if (w.delegation?.result?.gitHandoff && !w.delegation?.result?.mergeReceipt) return 0;
        return 3;
      };
      return rank(left) - rank(right);
    })
    .slice(0, 4);

  const upperWorks: SilanWork[] = [];
  const lowerWorks: SilanWork[] = [];
  for (const work of prioritized) {
    if (isWorkBehindOrNeedsRebase(work, headCommit) && lowerWorks.length < 2) {
      lowerWorks.push(work);
    } else if (upperWorks.length < 2) {
      upperWorks.push(work);
    } else {
      lowerWorks.push(work);
    }
  }

  const upperCount = upperWorks.length;
  const trunkY = upperCount >= 2 ? 78 : upperCount === 1 ? 54 : 34;
  const upperYs = upperCount >= 2 ? [20, 50] : upperCount === 1 ? [22] : [];
  const lowerYs = lowerWorks.map((_, idx) => trunkY + 36 + idx * 30);

  const buildLane = (work: SilanWork, y: number, slotIndex: number): SpaceTopologyLane => {
    const result = work.delegation?.result;
    const gitHandoff = result?.gitHandoff;
    const mergeReceipt = result?.mergeReceipt;
    const running = isWorkRunningOrQueued(work, input.runningValidationWorkIds);
    const needsRebase =
      !running &&
      (isWorkBehindOrNeedsRebase(work, headCommit) || work.delegation?.status === "failed");
    const gateStatus = gitHandoff
      ? resolveWorkGateStatus(gitHandoff, result?.verification?.gateReceipts)
      : { kind: "missing" as const };

    const kind: SpaceTopologyLaneKind = mergeReceipt
      ? "merged"
      : running
        ? "running"
        : needsRebase
          ? "needsRebase"
          : gateStatus.kind === "passed"
            ? "readyToMerge"
            : "needsRebase";

    const branchLabel =
      gitHandoff?.branch?.trim() ||
      (gitHandoff ? shortGitSha(gitHandoff.headCommit) : `work-${work.id.slice(0, 6)}`);
    const baseX =
      (gitHandoff?.baseCommit ? anchorXBySha.get(gitHandoff.baseCommit) : undefined) ??
      (kind === "needsRebase" && anchors.length > 1 ? anchors[0]!.x : headAnchorX);
    const nodeX = kind === "readyToMerge" || kind === "merged" ? 280 : 324 + slotIndex * 14;
    const returnX = kind === "readyToMerge" || kind === "merged" ? 306 : null;
    const liveProgress = input.workProgressById?.get(work.id) ?? work.delegation?.progress;

    return {
      workId: work.id,
      filterKey: work.id,
      workTitle: work.title,
      branchLabel,
      kind,
      y,
      baseX,
      nodeX,
      returnX,
      insertions: gitHandoff?.diffStat.insertions ?? 0,
      deletions: gitHandoff?.diffStat.deletions ?? 0,
      attempt: work.delegation?.attempt ?? null,
      progressSummary: summarizeLiveProgress(liveProgress),
      mergedShortSha: mergeReceipt ? shortGitSha(mergeReceipt.mergedCommit) : null,
      targetBranch: mergeReceipt?.targetBranch ?? primaryMount.branchName ?? "main",
      canFastForwardMerge:
        kind === "readyToMerge" &&
        gitHandoff !== undefined &&
        gitHandoff.highRiskPaths.length === 0,
      canRebase:
        gitHandoff !== undefined &&
        mergeReceipt === undefined &&
        !running &&
        kind === "needsRebase",
      specSnapshot: extractWorkSpecSnapshots(work)[0] ?? null,
    };
  };

  const lanes: SpaceTopologyLane[] = [
    ...upperWorks.map((work, idx) => buildLane(work, upperYs[idx] ?? 22, idx)),
    ...lowerWorks.map((work, idx) =>
      buildLane(work, lowerYs[idx] ?? trunkY + 36, upperWorks.length + idx),
    ),
  ];

  const secondaryMount = activeMounts.find((m) => m.id !== primaryMount.id) ?? null;
  const laneWithSnapshot =
    lanes.find((lane) => lane.kind === "running" && lane.specSnapshot !== null) ??
    lanes.find((lane) => lane.specSnapshot !== null) ??
    lanes.find((lane) => lane.kind === "running") ??
    lanes[0] ??
    null;
  const firstSnapshot = lanes.find((l) => l.specSnapshot !== null)?.specSnapshot ?? null;

  const lowestMainY = lowerYs.length > 0 ? lowerYs.at(-1)! : trunkY;
  const secondaryRail: SpaceTopologySecondaryRail | null =
    secondaryMount !== null || firstSnapshot !== null
      ? {
          filterKey: "spec-rail",
          title: secondaryMount?.title ?? firstSnapshot?.label ?? "specs-repo",
          branchLabel: secondaryMount?.branchName ?? "main",
          headShortSha: secondaryMount?.headCommit
            ? shortGitSha(secondaryMount.headCommit)
            : firstSnapshot?.headCommit
              ? shortGitSha(firstSnapshot.headCommit)
              : null,
          y: lowestMainY + 38,
          endX: laneWithSnapshot?.nodeX ?? 324,
          arrowX: laneWithSnapshot?.nodeX ?? 324,
          arrowTargetY:
            laneWithSnapshot && laneWithSnapshot.y < lowestMainY + 38
              ? laneWithSnapshot.y + 9
              : trunkY + 8,
          snapshot: firstSnapshot,
        }
      : null;

  const viewBoxHeight = (secondaryRail ? secondaryRail.y : lowestMainY) + 24;
  const hasMergedLane = lanes.some((lane) => lane.kind === "merged");

  return {
    viewBoxWidth: 640,
    viewBoxHeight,
    primaryTitle: primaryMount.title,
    primaryBranch: primaryMount.branchName ?? "main",
    trunkY,
    trunkStartX: 86,
    trunkSolidEndX: hasMergedLane ? 306 : headAnchorX,
    anchors,
    lanes,
    secondaryRail,
  };
}
