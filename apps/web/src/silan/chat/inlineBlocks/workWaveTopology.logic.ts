import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";

import { classifySilanWork } from "../thinking/WorkApproval.logic";
import { resolveWorkPostApprovalState } from "./workWaveModelOptions.logic";

export interface WaveFileOverlapSummary {
  readonly overlappingPaths: ReadonlyArray<string>;
  readonly hasRecordedFiles: boolean;
}

export type WaveLanePhase =
  | "proposed"
  | "queued"
  | "blocked"
  | "running"
  | "waiting"
  | "failed"
  | "awaitingAcceptance"
  | "done"
  | "merged";

export interface WaveTopologyLaneLayout {
  readonly workId: SilanWorkId;
  readonly index: number;
  readonly y: number;
  readonly hitRectY: number;
  readonly hitRectHeight: number;
  readonly title: string;
  readonly forkPath: string;
  readonly forkDashed: boolean;
  readonly convPath: string;
  readonly progressX: number;
  readonly phase: WaveLanePhase;
  readonly attempt: number;
  readonly hasReworkArc: boolean;
  readonly reworkArcStartX: number;
  readonly reworkArcMidX: number;
  readonly reworkArcPath: string;
  readonly headSha: string | null;
  readonly insertions: number | null;
  readonly deletions: number | null;
  readonly elapsedSeconds: number | null;
  readonly selected: boolean;
}

export interface WaveTopologyLayout {
  readonly viewBoxWidth: number;
  readonly viewBoxHeight: number;
  readonly originX: number;
  readonly startX: number;
  readonly endX: number;
  readonly spanWidth: number;
  readonly convX: number;
  readonly convLabelX: number;
  readonly centerY: number;
  readonly baseBranchLabel: string;
  readonly baseCommitShort: string | null;
  readonly targetBranchLabel: string;
  readonly convergenceState: "pending" | "active" | "review" | "merged";
  readonly lanes: ReadonlyArray<WaveTopologyLaneLayout>;
}

function shortSha(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= 7 ? trimmed : trimmed.slice(0, 7);
}

function normalizeRelativeWorkPath(rawPath: string): string {
  return rawPath
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+/u, "")
    .replace(/\/+$/u, "");
}

function resolveWorkRepoScope(work: SilanWork): string {
  if (work.mountId) return `mount:${work.mountId}`;
  if (work.projectId) return `project:${work.projectId}`;
  if (work.resource.kind === "projectWorktree") {
    if (work.resource.mountId) return `mount:${work.resource.mountId}`;
    return `project:${work.resource.projectId}`;
  }
  return "default";
}

function collectWorkTouchedPaths(
  work: SilanWork,
  progress: SilanWorkProgress | undefined,
): ReadonlyArray<string> {
  const paths = new Set<string>();
  const handoff = work.delegation?.result?.gitHandoff;
  if (handoff) {
    for (const entry of handoff.changedEntries) {
      const normalized = normalizeRelativeWorkPath(entry.path);
      if (normalized) paths.add(normalized);
      if (entry.oldPath) {
        const oldNormalized = normalizeRelativeWorkPath(entry.oldPath);
        if (oldNormalized) paths.add(oldNormalized);
      }
    }
  }
  for (const file of work.delegation?.result?.files ?? []) {
    const normalized = normalizeRelativeWorkPath(file.path);
    if (normalized) paths.add(normalized);
  }
  for (const filePath of progress?.files ?? []) {
    const normalized = normalizeRelativeWorkPath(filePath);
    if (normalized) paths.add(normalized);
  }
  return [...paths];
}

export function selectCodingWaveWorks(works: ReadonlyArray<SilanWork>): ReadonlyArray<SilanWork> {
  return works.filter((work) => work.executor.kind === "t3Provider" && work.status !== "revoked");
}

export function detectWaveFileOverlap(
  works: ReadonlyArray<SilanWork>,
  progressByWorkId?: ReadonlyMap<SilanWorkId, SilanWorkProgress | undefined> | undefined,
): WaveFileOverlapSummary {
  const ownersByScopedPath = new Map<string, { displayPath: string; workIds: Set<string> }>();
  let hasRecordedFiles = false;

  for (const work of works) {
    const scope = resolveWorkRepoScope(work);
    const touched = collectWorkTouchedPaths(
      work,
      progressByWorkId?.get(work.id) ?? work.delegation?.progress,
    );
    if (touched.length > 0) hasRecordedFiles = true;
    for (const relPath of touched) {
      const key = `${scope}::${relPath}`;
      let record = ownersByScopedPath.get(key);
      if (!record) {
        record = { displayPath: relPath, workIds: new Set() };
        ownersByScopedPath.set(key, record);
      }
      record.workIds.add(work.id);
    }
  }

  const overlapping = new Set<string>();
  for (const { displayPath, workIds } of ownersByScopedPath.values()) {
    if (workIds.size >= 2) {
      overlapping.add(displayPath);
    }
  }

  return {
    overlappingPaths: [...overlapping].toSorted((a, b) => a.localeCompare(b)),
    hasRecordedFiles,
  };
}

function truncateSvgTitle(title: string, maxChars: number): string {
  const trimmed = title.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function sumProgressDiffCounts(progress: SilanWorkProgress | undefined): {
  readonly insertions: number;
  readonly deletions: number;
} | null {
  if (!progress?.recentActivities?.length) return null;
  let insertions = 0;
  let deletions = 0;
  let found = false;
  for (const act of progress.recentActivities) {
    if (act.additions !== undefined || act.deletions !== undefined) {
      insertions += act.additions ?? 0;
      deletions += act.deletions ?? 0;
      found = true;
    }
  }
  return found ? { insertions, deletions } : null;
}

function resolveLanePhase(work: SilanWork, nowMs: number): WaveLanePhase {
  if (work.delegation?.result?.mergeReceipt !== undefined) return "merged";
  const active = work.status === "proposed" || work.status === "approved";
  const expired = active && Date.parse(work.expiresAt) <= nowMs;
  const postApproval = resolveWorkPostApprovalState(work, expired);
  if (postApproval?.kind === "queued_to_start") return "queued";
  if (postApproval?.kind === "blocked") return "blocked";
  if (work.status === "proposed" && !expired) return "proposed";

  const classified = classifySilanWork(work, expired);
  if (classified.state.label === "clarification") return "waiting";
  if (classified.state.running) return "running";
  // A result waiting for the user's acceptance is not done yet, whatever the runner reported.
  if (classified.surface.kind === "ask") {
    return classified.surface.askKind === "review" ? "awaitingAcceptance" : "waiting";
  }
  if (classified.surface.kind === "failure" || classified.state.label === "cancelled") {
    return "failed";
  }
  if (
    classified.surface.kind === "row" &&
    (classified.surface.tone === "done" || work.delegation?.result !== undefined)
  ) {
    return "done";
  }
  if (work.delegation?.result !== undefined || work.status === "completed") {
    return "done";
  }
  return expired ? "failed" : "proposed";
}

function computeLaneProgressRatio(
  phase: WaveLanePhase,
  progress: SilanWorkProgress | undefined,
): number {
  switch (phase) {
    case "proposed":
    case "queued":
      return 0;
    case "blocked":
      return 0.12;
    case "waiting":
      return 0.48;
    case "running": {
      if (
        progress?.setupStatus &&
        (progress.setupStatus.phase === "preparing" || progress.setupStatus.phase === "running")
      ) {
        return 0.2;
      }
      const steps = progress?.steps;
      if (steps && steps.length > 0) {
        const completed =
          (progress.stepsBefore ?? 0) + steps.filter((step) => step.status === "completed").length;
        const total = (progress.stepsBefore ?? 0) + steps.length + (progress.stepsAfter ?? 0);
        if (total > 0) {
          return Math.min(0.84, Math.max(0.32, 0.28 + (completed / total) * 0.56));
        }
      }
      return 0.62;
    }
    case "failed":
      return 0.68;
    case "awaitingAcceptance":
      return 0.88;
    case "done":
      return 0.93;
    case "merged":
      return 1;
  }
}

export function formatTopologyClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = String(Math.floor(safe / 60)).padStart(2, "0");
  const secs = String(safe % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

export function buildWaveTopologyLayout(input: {
  readonly works: ReadonlyArray<SilanWork>;
  readonly progressByWorkId?: ReadonlyMap<SilanWorkId, SilanWorkProgress | undefined> | undefined;
  readonly compact?: boolean | undefined;
  readonly nowMs?: number | undefined;
  readonly selectedWorkId?: SilanWorkId | null | undefined;
}): WaveTopologyLayout {
  const compact = input.compact === true;
  const nowMs = input.nowMs ?? Date.now();
  const viewBoxWidth = compact ? 360 : 640;
  const originX = compact ? 24 : 38;
  const startX = compact ? 68 : 116;
  const endX = compact ? 292 : 496;
  const spanWidth = endX - startX;
  const convX = compact ? 334 : 572;
  const convLabelX = compact ? 334 : 582;

  let currentY = 26;
  const rawYs: Array<{ y: number; hasRework: boolean; phase: WaveLanePhase }> = [];
  for (let index = 0; index < input.works.length; index += 1) {
    const work = input.works[index]!;
    const phase = resolveLanePhase(work, nowMs);
    const attempt = work.delegation?.attempt ?? 1;
    const hasRework = attempt >= 2 && phase !== "proposed" && phase !== "queued";
    rawYs.push({ y: currentY, hasRework, phase });
    currentY += hasRework ? 52 : 48;
  }

  const firstY = rawYs[0]?.y ?? 26;
  const lastEntry = rawYs.at(-1);
  const lastY = lastEntry?.y ?? 74;
  const viewBoxHeight = Math.max(116, lastY + (lastEntry?.hasRework ? 32 : 24));
  const centerY = Math.round((firstY + lastY) / 2);
  const midFork = Math.round((originX + 5 + startX) / 2);
  const midConv = Math.round((endX + convX - 7) / 2);

  let baseBranchLabel = "main";
  let baseCommitShort: string | null = null;
  let targetBranchLabel = "main";

  for (const work of input.works) {
    if (work.baseRef) {
      baseBranchLabel = work.baseRef;
      targetBranchLabel = work.baseRef;
      break;
    }
    const proposedTarget = work.delegation?.result?.mergeProposed?.targetBranch;
    const mergedTarget = work.delegation?.result?.mergeReceipt?.targetBranch;
    if (mergedTarget || proposedTarget) {
      targetBranchLabel = (mergedTarget ?? proposedTarget)!;
      baseBranchLabel = targetBranchLabel;
      break;
    }
  }

  for (const work of input.works) {
    const handoffBase = work.delegation?.result?.gitHandoff?.baseCommit;
    const worktreeBase =
      work.resource.kind === "projectWorktree" ? work.resource.baseCommit : undefined;
    const candidate = shortSha(handoffBase ?? worktreeBase);
    if (candidate) {
      baseCommitShort = candidate;
      break;
    }
  }

  const lanes: WaveTopologyLaneLayout[] = input.works.map((work, index) => {
    const meta = rawYs[index]!;
    const progress = input.progressByWorkId?.get(work.id) ?? work.delegation?.progress;
    const ratio = computeLaneProgressRatio(meta.phase, progress);
    const progressX = Math.round(startX + spanWidth * ratio);
    const attempt = work.delegation?.attempt ?? 1;
    const handoff = work.delegation?.result?.gitHandoff;
    const mergeReceipt = work.delegation?.result?.mergeReceipt;
    const headSha = shortSha(mergeReceipt?.mergedCommit ?? handoff?.headCommit);
    const liveDiff = sumProgressDiffCounts(progress);
    const insertions = handoff ? handoff.diffStat.insertions : (liveDiff?.insertions ?? null);
    const deletions = handoff ? handoff.diffStat.deletions : (liveDiff?.deletions ?? null);

    const startMs = work.delegation
      ? Date.parse(work.delegation.startedAt ?? work.delegation.requestedAt)
      : NaN;
    const endMs = work.delegation?.finishedAt ? Date.parse(work.delegation.finishedAt) : nowMs;
    const elapsedSeconds =
      Number.isFinite(startMs) && Number.isFinite(endMs)
        ? Math.max(0, Math.floor((endMs - startMs) / 1000))
        : null;

    const forkPath =
      Math.abs(meta.y - centerY) <= 1
        ? `M ${originX + 5} ${centerY} L ${startX} ${meta.y}`
        : `M ${originX + 5} ${centerY} C ${midFork} ${centerY}, ${midFork} ${meta.y}, ${startX} ${meta.y}`;
    const convPath =
      Math.abs(meta.y - centerY) <= 1
        ? `M ${endX} ${meta.y} L ${convX - 7} ${centerY}`
        : `M ${endX} ${meta.y} C ${midConv} ${meta.y}, ${midConv} ${centerY}, ${convX - 7} ${centerY}`;

    const arcEnd = Math.max(startX + 44, progressX);
    const reworkArcStartX = Math.min(arcEnd - 18, Math.round(startX + spanWidth * 0.56));
    const reworkArcMidX = Math.round((reworkArcStartX + arcEnd) / 2);
    const reworkArcPath = `M ${reworkArcStartX + 3} ${meta.y + 2} Q ${reworkArcMidX} ${meta.y + 18} ${arcEnd - 3} ${meta.y + 2}`;

    return {
      workId: work.id,
      index,
      y: meta.y,
      hitRectY: meta.y - 23,
      hitRectHeight: meta.hasRework ? 49 : 34,
      title: truncateSvgTitle(work.title, compact ? 15 : 26),
      forkPath,
      forkDashed: meta.phase === "proposed" || meta.phase === "queued",
      convPath,
      progressX,
      phase: meta.phase,
      attempt,
      hasReworkArc: meta.hasRework,
      reworkArcStartX,
      reworkArcMidX,
      reworkArcPath,
      headSha,
      insertions,
      deletions,
      elapsedSeconds,
      selected: input.selectedWorkId === work.id,
    };
  });

  const allMerged = lanes.length > 0 && lanes.every((lane) => lane.phase === "merged");
  const allPending =
    lanes.length > 0 && lanes.every((lane) => lane.phase === "proposed" || lane.phase === "queued");
  const allTerminal =
    lanes.length > 0 &&
    lanes.every(
      (lane) =>
        lane.phase === "done" ||
        lane.phase === "merged" ||
        lane.phase === "failed" ||
        lane.phase === "awaitingAcceptance",
    );
  const convergenceState = allMerged
    ? "merged"
    : allPending
      ? "pending"
      : allTerminal
        ? "review"
        : "active";

  return {
    viewBoxWidth,
    viewBoxHeight,
    originX,
    startX,
    endX,
    spanWidth,
    convX,
    convLabelX,
    centerY,
    baseBranchLabel: truncateSvgTitle(baseBranchLabel, compact ? 8 : 12),
    baseCommitShort,
    targetBranchLabel: truncateSvgTitle(targetBranchLabel, compact ? 8 : 12),
    convergenceState,
    lanes,
  };
}
