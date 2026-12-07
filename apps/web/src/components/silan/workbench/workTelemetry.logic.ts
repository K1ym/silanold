import type {
  SilanWork,
  SilanWorkGitChangedEntry,
  SilanWorkProgress,
} from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";

import { classifyUnifiedDiffLine, type WorkGateStatus } from "../SilanWorkGitHandoffPanel.logic";

export interface FallbackUnifiedDiffRow {
  readonly rowKey: string;
  readonly lineNo: string;
  readonly kind: "hunk" | "add" | "del" | "context";
  readonly text: string;
}

export function buildFallbackUnifiedDiffRows(
  patchSource: string,
): ReadonlyArray<FallbackUnifiedDiffRow> {
  const rows: FallbackUnifiedDiffRow[] = [];
  let ordinal = 0;
  for (const line of patchSource.split("\n")) {
    ordinal += 1;
    const kind = classifyUnifiedDiffLine(line);
    if (kind === "header") continue;
    rows.push({
      rowKey: `L${ordinal}:${line.slice(0, 24)}`,
      lineNo: kind === "hunk" ? "" : String(ordinal),
      kind,
      text: line || " ",
    });
  }
  return rows;
}

export interface FileDiffLineStat {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

export function parseUnifiedDiffFileStats(diffText: string): ReadonlyMap<string, FileDiffLineStat> {
  const stats = new Map<string, { additions: number; deletions: number }>();
  if (!diffText) return new Map();
  let currentPath: string | null = null;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const bMatch = /\sb\/(.+)$/u.exec(line);
      currentPath = bMatch?.[1]?.trim() ?? null;
      if (currentPath && !stats.has(currentPath)) {
        stats.set(currentPath, { additions: 0, deletions: 0 });
      }
      continue;
    }
    if (line.startsWith("+++ b/")) {
      currentPath = line.slice(6).trim();
      if (currentPath && !stats.has(currentPath)) {
        stats.set(currentPath, { additions: 0, deletions: 0 });
      }
      continue;
    }
    if (
      !currentPath ||
      line.startsWith("@@") ||
      line.startsWith("---") ||
      line.startsWith("index ")
    )
      continue;
    const entry = stats.get(currentPath);
    if (!entry) continue;
    if (line.startsWith("+")) entry.additions += 1;
    else if (line.startsWith("-")) entry.deletions += 1;
  }
  const out = new Map<string, FileDiffLineStat>();
  for (const [path, value] of stats) {
    out.set(path, { path, additions: value.additions, deletions: value.deletions });
  }
  return out;
}

export interface ModuleDiffSegment {
  readonly moduleKey: string;
  readonly weight: number;
  readonly percentage: number;
  readonly fileCount: number;
  readonly toneIndex: number;
}

export function extractModuleKeyForPath(rawPath: string): string {
  const normalized = rawPath.replaceAll("\\", "/").replace(/^\/+/u, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 1) return "root";
  if ((parts[0] === "apps" || parts[0] === "packages" || parts[0] === "infra") && parts[1]) {
    if (parts[2] === "src" && parts[3] === "silan" && parts[4]) {
      return parts[4];
    }
    if (parts[2] === "src" && parts[3] && parts[3] !== "silan") {
      return `${parts[1]}/${parts[3]}`;
    }
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0]!;
}

export function computeModuleDiffBreakdown(
  entries: ReadonlyArray<SilanWorkGitChangedEntry>,
  statsByPath: ReadonlyMap<string, FileDiffLineStat>,
): ReadonlyArray<ModuleDiffSegment> {
  if (entries.length === 0) return [];
  const groups = new Map<string, { weight: number; fileCount: number }>();
  for (const entry of entries) {
    const key = extractModuleKeyForPath(entry.path);
    const stat = statsByPath.get(entry.path);
    const lines = stat ? stat.additions + stat.deletions : 0;
    const weight = Math.max(1, lines);
    const cur = groups.get(key) ?? { weight: 0, fileCount: 0 };
    groups.set(key, { weight: cur.weight + weight, fileCount: cur.fileCount + 1 });
  }

  const sorted = [...groups.entries()].toSorted(
    (a, b) => b[1].weight - a[1].weight || a[0].localeCompare(b[0]),
  );
  const top = sorted.slice(0, 4);
  if (sorted.length > 4) {
    const rest = sorted.slice(4).reduce(
      (acc, [, val]) => ({
        weight: acc.weight + val.weight,
        fileCount: acc.fileCount + val.fileCount,
      }),
      { weight: 0, fileCount: 0 },
    );
    top.push(["other", rest]);
  }
  const totalWeight = Math.max(
    1,
    top.reduce((sum, [, val]) => sum + val.weight, 0),
  );
  return top.map(([moduleKey, val], idx) => ({
    moduleKey,
    weight: val.weight,
    percentage: Math.max(1, Math.round((val.weight / totalWeight) * 100)),
    fileCount: val.fileCount,
    toneIndex: idx,
  }));
}

export interface WorkTraceTelemetry {
  readonly durationLabel: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly usedTokens: number | null;
  readonly maxTokens: number | null;
  readonly cacheHitPercent: number | null;
  readonly segments: ReadonlyArray<{
    readonly id: "cached" | "freshInput" | "output" | "setup" | "thinking" | "files" | "commands";
    readonly percentage: number;
    readonly toneIndex: number;
    readonly valueLabel: string;
  }>;
}

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export function deriveWorkTraceTelemetry(input: {
  readonly work: SilanWork | null;
  readonly progress: SilanWorkProgress | undefined;
  readonly nowMs: number;
}): WorkTraceTelemetry {
  const delegation = input.work?.delegation;
  const startMs = delegation ? Date.parse(delegation.startedAt ?? delegation.requestedAt) : NaN;
  const endMs = delegation?.finishedAt ? Date.parse(delegation.finishedAt) : input.nowMs;
  const durationLabel =
    Number.isFinite(startMs) && Number.isFinite(endMs)
      ? formatDuration(Math.max(0, endMs - startMs))
      : "-";

  const live = input.progress?.liveUsage;
  const turnTokens = delegation?.usage?.tokens;
  const snapshot = delegation?.usage?.snapshot;

  const inputTokens = live?.inputTokens ?? turnTokens?.inputTokens ?? snapshot?.inputTokens ?? null;
  const outputTokens =
    live?.outputTokens ?? turnTokens?.outputTokens ?? snapshot?.outputTokens ?? null;
  const cachedInputTokens =
    live?.cachedInputTokens ?? turnTokens?.cachedInputTokens ?? snapshot?.cachedInputTokens ?? null;
  const usedTokens =
    snapshot?.usedTokens ??
    (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : inputTokens);
  const maxTokens =
    snapshot?.maxTokens !== undefined && snapshot.maxTokens !== null && snapshot.maxTokens > 0
      ? snapshot.maxTokens
      : null;

  const cacheHitPercent =
    inputTokens !== null && inputTokens > 0 && cachedInputTokens !== null
      ? Math.round(Math.min(1, Math.max(0, cachedInputTokens / inputTokens)) * 100)
      : null;

  if (inputTokens !== null && outputTokens !== null && inputTokens + outputTokens > 0) {
    const cached = Math.min(inputTokens, Math.max(0, cachedInputTokens ?? 0));
    const fresh = Math.max(0, inputTokens - cached);
    const total = Math.max(1, cached + fresh + outputTokens);
    const segments = [
      ...(cached > 0
        ? [
            {
              id: "cached" as const,
              percentage: Math.max(4, Math.round((cached / total) * 100)),
              toneIndex: 3,
              valueLabel: formatCompactTokens(cached),
            },
          ]
        : []),
      ...(fresh > 0
        ? [
            {
              id: "freshInput" as const,
              percentage: Math.max(4, Math.round((fresh / total) * 100)),
              toneIndex: 0,
              valueLabel: formatCompactTokens(fresh),
            },
          ]
        : []),
      ...(outputTokens > 0
        ? [
            {
              id: "output" as const,
              percentage: Math.max(4, Math.round((outputTokens / total) * 100)),
              toneIndex: 1,
              valueLabel: formatCompactTokens(outputTokens),
            },
          ]
        : []),
    ];
    return {
      durationLabel,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      usedTokens,
      maxTokens,
      cacheHitPercent,
      segments,
    };
  }

  const activities = input.progress?.recentActivities ?? [];
  const setupWeight = input.progress?.setupStatus ? 1 : 0;
  const thinkWeight =
    activities.filter((a) => a.kind === "thinking").length +
    (input.progress?.latestThoughtSummary ? 1 : 0);
  const fileWeight = Math.max(
    activities.filter((a) => a.kind === "file").length,
    input.progress?.files.length ? 1 : 0,
  );
  const cmdWeight = activities.filter((a) => a.kind === "command" || a.kind === "tool").length;
  const totalAct = setupWeight + thinkWeight + fileWeight + cmdWeight;

  const segments =
    totalAct > 0
      ? [
          ...(setupWeight > 0
            ? [
                {
                  id: "setup" as const,
                  percentage: Math.round((setupWeight / totalAct) * 100),
                  toneIndex: 3,
                  valueLabel: String(setupWeight),
                },
              ]
            : []),
          ...(thinkWeight > 0
            ? [
                {
                  id: "thinking" as const,
                  percentage: Math.round((thinkWeight / totalAct) * 100),
                  toneIndex: 0,
                  valueLabel: String(thinkWeight),
                },
              ]
            : []),
          ...(fileWeight > 0
            ? [
                {
                  id: "files" as const,
                  percentage: Math.round((fileWeight / totalAct) * 100),
                  toneIndex: 1,
                  valueLabel: String(fileWeight),
                },
              ]
            : []),
          ...(cmdWeight > 0
            ? [
                {
                  id: "commands" as const,
                  percentage: Math.round((cmdWeight / totalAct) * 100),
                  toneIndex: 2,
                  valueLabel: String(cmdWeight),
                },
              ]
            : []),
        ]
      : [];

  return {
    durationLabel,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    usedTokens,
    maxTokens,
    cacheHitPercent,
    segments,
  };
}

export interface TerminalErrorSnippet {
  readonly id: string;
  readonly command?: string | undefined;
  readonly text: string;
}

export function extractTerminalErrorSnippets(input: {
  readonly progress: SilanWorkProgress | undefined;
  readonly gateStatus: WorkGateStatus;
}): ReadonlyArray<TerminalErrorSnippet> {
  const items: TerminalErrorSnippet[] = [];
  if (input.progress?.setupStatus?.phase === "failed" && input.progress.setupStatus.tail) {
    items.push({
      id: "setup-failed",
      command: "worktree setup",
      text: input.progress.setupStatus.tail.trim(),
    });
  }
  for (const act of input.progress?.recentActivities ?? []) {
    if (
      (act.status === "failed" ||
        act.kind === "error" ||
        (act.exitCode !== undefined && act.exitCode !== 0)) &&
      act.outputTail
    ) {
      items.push({
        id: act.id,
        command: act.command ?? act.title,
        text: act.outputTail.trim(),
      });
    }
  }
  if (input.gateStatus.kind === "failed" && input.gateStatus.receipt.summary.trim().length > 0) {
    items.push({
      id: `gate:${input.gateStatus.receipt.headCommit}`,
      command: input.gateStatus.receipt.kind,
      text: input.gateStatus.receipt.summary.trim(),
    });
  }
  return items;
}
