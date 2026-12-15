import * as DateTime from "effect/DateTime";
import type * as Path from "effect/Path";
import type {
  SilanWorkProgress,
  SilanWorkProgressStep,
  SilanWorkTestCount,
} from "@t3tools/contracts/silan/work";
import {
  SILAN_WORK_PROGRESS_MAX_FILES,
  SILAN_WORK_PROGRESS_MAX_STEP_LENGTH,
  SILAN_WORK_PROGRESS_MAX_STEPS,
} from "@t3tools/contracts/silan/work";
import { IsoDateTime } from "@t3tools/contracts";
import type { SilanExecutionTurnItem } from "@t3tools/contracts/silan/execution";

/** The fields of the `workProgress` run event that change for one turn item. */
export interface SilanWorkProgressDelta {
  readonly revision: number;
  readonly steps?: ReadonlyArray<SilanWorkProgressStep>;
  readonly stepsBefore?: number;
  readonly stepsAfter?: number;
  readonly tests?: SilanWorkTestCount;
  readonly filesAdded?: { readonly from: number; readonly paths: ReadonlyArray<string> };
  readonly filesTruncated?: true;
  readonly filesOutside?: number;
  readonly telemetryChanged?: true;
}

const activityTypes = new Set([
  "reasoning",
  "dynamic_tool",
  "mcp_tool_call",
  "file_search",
  "web_search",
  "file_change",
  "command_execution",
  "error",
]);

export const isWorkProgressItem = (item: SilanExecutionTurnItem): boolean =>
  item.type === "todo_list" || activityTypes.has(item.type);

const ANSI_ESCAPE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

// The schema bounds step text in UTF-16 units; cutting there must not leave a
// lone high surrogate at the end.
const truncate = (text: string, max: number) => {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max);
  const tail = cut.charCodeAt(cut.length - 1);
  return tail >= 0xd800 && tail <= 0xdbff ? cut.slice(0, -1) : cut;
};

const sameSteps = (
  a: ReadonlyArray<SilanWorkProgressStep> | undefined,
  b: ReadonlyArray<SilanWorkProgressStep>,
) =>
  a !== undefined &&
  a.length === b.length &&
  a.every((step, index) => step.text === b[index]!.text && step.status === b[index]!.status);

const windowSteps = (item: Extract<SilanExecutionTurnItem, { type: "todo_list" }>) => {
  const steps = item.steps.map((step) => ({
    text: truncate(step.text, SILAN_WORK_PROGRESS_MAX_STEP_LENGTH) || "…",
    status: step.status,
  }));
  const total = steps.length;
  if (total <= SILAN_WORK_PROGRESS_MAX_STEPS) {
    return { steps, stepsBefore: 0, stepsAfter: 0 };
  }
  // Keep the active step inside the window with a few finished ones above it.
  const running = steps.findIndex(({ status }) => status === "running");
  const pending = running === -1 ? steps.findIndex(({ status }) => status === "pending") : -1;
  const anchor = running !== -1 ? running : pending !== -1 ? pending : total - 1;
  const start = Math.min(Math.max(anchor - 5, 0), total - SILAN_WORK_PROGRESS_MAX_STEPS);
  return {
    steps: steps.slice(start, start + SILAN_WORK_PROGRESS_MAX_STEPS),
    stepsBefore: start,
    stepsAfter: total - start - SILAN_WORK_PROGRESS_MAX_STEPS,
  };
};

const COMMAND_OUTPUT_TAIL = 4096;

const numberIn = (text: string, pattern: RegExp) => {
  const match = text.match(pattern);
  return match ? Number(match[1]) : 0;
};

const vitestCount = (output: string): SilanWorkTestCount | undefined => {
  let count: SilanWorkTestCount | undefined;
  for (const match of output.matchAll(/^\s*Tests\s{2,}(.*?)\((\d+)\)\s*$/gm)) {
    const parts = match[1]!;
    count = {
      passed: numberIn(parts, /(\d+) passed\b/),
      failed: numberIn(parts, /(\d+) failed\b/),
      total: Number(match[2]),
    };
  }
  return count;
};

const jestCount = (output: string): SilanWorkTestCount | undefined => {
  let count: SilanWorkTestCount | undefined;
  for (const match of output.matchAll(/^Tests:\s+(.*?)(\d+) total\s*$/gm)) {
    const parts = match[1]!;
    count = {
      passed: numberIn(parts, /(\d+) passed\b/),
      failed: numberIn(parts, /(\d+) failed\b/),
      total: Number(match[2]),
    };
  }
  return count;
};

const pytestCount = (output: string): SilanWorkTestCount | undefined => {
  let count: SilanWorkTestCount | undefined;
  for (const match of output.matchAll(/^=+ (.*) in [\d.]+s(?: \([^)]*\))? =+\s*$/gm)) {
    const parts = match[1]!;
    const passed = numberIn(parts, /(\d+) passed\b/);
    const failed = numberIn(parts, /(\d+) failed\b/) + numberIn(parts, /(\d+) errors?\b/);
    const total =
      passed +
      failed +
      numberIn(parts, /(\d+) skipped\b/) +
      numberIn(parts, /(\d+) xfailed\b/) +
      numberIn(parts, /(\d+) xpassed\b/);
    count = { passed, failed, total };
  }
  return count;
};

const cargoCount = (output: string): SilanWorkTestCount | undefined => {
  let count: SilanWorkTestCount | undefined;
  for (const match of output.matchAll(
    /^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;/gm,
  )) {
    const passed = Number(match[1]);
    const failed = Number(match[2]);
    const ignored = Number(match[3]);
    count =
      count === undefined
        ? { passed, failed, total: passed + failed + ignored }
        : {
            passed: count.passed + passed,
            failed: count.failed + failed,
            total: count.total + passed + failed + ignored,
          };
  }
  return count;
};

const mochaCount = (output: string): SilanWorkTestCount | undefined => {
  const lines = output.split("\n");
  let count: SilanWorkTestCount | undefined;
  for (let index = 0; index < lines.length; index++) {
    const passing = lines[index]!.match(/^\s*(\d+) passing \(/);
    if (!passing) continue;
    let failing = 0;
    let pending = 0;
    for (let rest = index + 1; rest < lines.length; rest++) {
      const line = lines[rest]!;
      const failed = line.match(/^\s*(\d+) failing\s*$/);
      if (failed) {
        failing = Number(failed[1]);
        continue;
      }
      const skipped = line.match(/^\s*(\d+) pending\s*$/);
      if (skipped) {
        pending = Number(skipped[1]);
        continue;
      }
      if (line.match(/^\s*\d+ passing \(/)) break;
    }
    count = {
      passed: Number(passing[1]),
      failed: failing,
      total: Number(passing[1]) + failing + pending,
    };
  }
  return count;
};

const testCounts = [vitestCount, jestCount, pytestCount, cargoCount, mochaCount] as const;

const testsFromOutput = (output: string): SilanWorkTestCount | undefined => {
  const tail = output.slice(-COMMAND_OUTPUT_TAIL).replace(ANSI_ESCAPE, "");
  let count: SilanWorkTestCount | undefined;
  let matched = 0;
  for (const parse of testCounts) {
    const next = parse(tail);
    if (next === undefined) continue;
    matched += 1;
    count = next;
  }
  // Lines from two different frameworks make the summary ambiguous.
  return matched === 1 ? count : undefined;
};

const sameTests = (a: SilanWorkTestCount | undefined, b: SilanWorkTestCount) =>
  a !== undefined && a.passed === b.passed && a.failed === b.failed && a.total === b.total;

const TERMINAL = new Set(["completed", "failed"]);

type Activity = NonNullable<SilanWorkProgress["recentActivities"]>[number];

export const safeProgressText = (text: string, max: number, tail = false) => {
  const sample = tail ? text.slice(-8192) : text.slice(0, 8192);
  const clean = sample
    .replace(ANSI_ESCAPE, "")
    .replace(/\b(?:Bearer|Basic)\s+[\w.+/=-]+/giu, "[redacted]")
    .replace(/\b(?:gh[pousr]_[a-z0-9_]+|sk-[a-z0-9_-]{16,})\b/giu, "[redacted]")
    .replace(
      /(\b[\w.-]*(?:token|password|passwd|secret|api[-_]?key)[\w.-]*\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s;&,]+)/giu,
      "$1[redacted]",
    )
    .toWellFormed();
  return truncate(tail ? clean.slice(-max) : clean, max) || undefined;
};

function activityFor(item: SilanExecutionTurnItem, at: string): Activity | undefined {
  if (!item.id || !activityTypes.has(item.type)) return;
  const status =
    item.status === "failed" ||
    item.type === "error" ||
    (item.type === "command_execution" &&
      (item.outputIndicatesFailure || (item.exitCode ?? 0) !== 0))
      ? "failed"
      : item.status === "completed"
        ? "completed"
        : "running";
  const kind =
    item.type === "reasoning"
      ? "thinking"
      : item.type === "command_execution"
        ? "command"
        : item.type === "file_change" || item.type === "file_search"
          ? "file"
          : item.type === "error"
            ? "error"
            : "tool";
  const title = safeProgressText(item.title ?? kind, 256) ?? kind;
  const command = item.type === "command_execution" ? safeProgressText(item.input, 400) : undefined;
  const output =
    item.type === "command_execution"
      ? item.output
      : item.type === "error"
        ? item.failure.message
        : undefined;
  const outputTail = output === undefined ? undefined : safeProgressText(output, 512, true);
  const targetPath =
    item.type === "file_change"
      ? safeProgressText(item.fileName, 400)
      : item.type === "file_search" && item.pattern
        ? safeProgressText(item.pattern, 400)
        : undefined;
  return {
    id: truncate(item.id, 256),
    kind,
    title,
    status,
    timestamp: IsoDateTime.make(at),
    ...(command ? { command } : {}),
    ...(outputTail ? { outputTail } : {}),
    ...(targetPath ? { targetPath } : {}),
    ...(item.type === "command_execution" && item.exitCode !== undefined
      ? { exitCode: item.exitCode }
      : {}),
    ...(item.type === "file_change" && item.additions !== undefined
      ? { additions: item.additions }
      : {}),
    ...(item.type === "file_change" && item.deletions !== undefined
      ? { deletions: item.deletions }
      : {}),
  };
}

function activityProgress(previous: SilanWorkProgress | undefined, item: SilanExecutionTurnItem) {
  if (!item.updatedAt) return;
  const at = DateTime.formatIso(item.updatedAt);
  const next = activityFor(item, at);
  if (!next) return;
  const recent = previous?.recentActivities ?? [];
  const prior = recent.find(({ id }) => id === next.id);
  const thought = item.type === "reasoning" ? safeProgressText(item.text, 400) : undefined;
  if (prior?.status === next.status) {
    if (next.status === "running" && Date.parse(at) - Date.parse(prior.timestamp) < 1000) return;
    if (
      JSON.stringify({ ...prior, timestamp: next.timestamp }) === JSON.stringify(next) &&
      (thought === undefined || thought === previous?.latestThoughtSummary)
    )
      return;
  }

  const recentActivities = [...recent.filter(({ id }) => id !== next.id), next].slice(-16);
  const current = recentActivities.findLast(
    ({ status, kind }) => status === "running" && kind !== "error",
  );
  const detail = current?.command ?? current?.targetPath;
  const activeActivity =
    current && current.kind !== "error"
      ? {
          kind: current.kind,
          label: current.title,
          startedAt:
            current.id === next.id && item.startedAt
              ? IsoDateTime.make(DateTime.formatIso(item.startedAt))
              : previous?.activeActivity?.label === current.title
                ? previous.activeActivity.startedAt
                : current.timestamp,
          ...(detail ? { detail } : {}),
        }
      : undefined;
  const latestThoughtSummary = thought ?? previous?.latestThoughtSummary;
  return {
    recentActivities,
    ...(activeActivity ? { activeActivity } : {}),
    ...(latestThoughtSummary ? { latestThoughtSummary } : {}),
  };
}

/**
 * Fold one stored `turn-item.updated` into the attempt's client-visible
 * progress. Returns undefined when nothing visible changed, so callers skip
 * the write and the push entirely.
 */
export const nextWorkProgress = (
  previous: SilanWorkProgress | undefined,
  item: SilanExecutionTurnItem,
  directory: string,
  path: Path.Path,
): { readonly progress: SilanWorkProgress; readonly delta: SilanWorkProgressDelta } | undefined => {
  const files = [...(previous?.files ?? [])];
  let steps = previous?.steps;
  let stepsBefore = previous?.stepsBefore ?? 0;
  let stepsAfter = previous?.stepsAfter ?? 0;
  let tests = previous?.tests;
  let filesTruncated = previous?.filesTruncated === true;
  let filesOutside = previous?.filesOutside ?? 0;
  if (!isWorkProgressItem(item)) return undefined;
  const activity = activityProgress(previous, item);
  const delta: {
    -readonly [K in keyof SilanWorkProgressDelta]: SilanWorkProgressDelta[K];
  } = { revision: (previous?.revision ?? 0) + 1 };
  if (activity) delta.telemetryChanged = true;

  if (item.type === "todo_list") {
    const next = windowSteps(item);
    const countersChanged = next.stepsBefore !== stepsBefore || next.stepsAfter !== stepsAfter;
    if (sameSteps(steps, next.steps) && !countersChanged) return undefined;
    steps = next.steps;
    stepsBefore = next.stepsBefore;
    stepsAfter = next.stepsAfter;
    delta.steps = steps;
    if (stepsBefore > 0) delta.stepsBefore = stepsBefore;
    if (stepsAfter > 0) delta.stepsAfter = stepsAfter;
  } else if (item.type === "file_change" && item.status === "completed") {
    const resolved = path.resolve(directory, item.fileName);
    const relative = path.relative(directory, resolved);
    if (
      relative === "" ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      filesOutside += 1;
      delta.filesOutside = filesOutside;
    } else {
      const name = relative.split(path.sep).join("/");
      if (
        !files.includes(name) &&
        files.length >= SILAN_WORK_PROGRESS_MAX_FILES &&
        !filesTruncated
      ) {
        filesTruncated = true;
        delta.filesTruncated = true;
      } else if (!files.includes(name) && !filesTruncated) {
        delta.filesAdded = { from: files.length, paths: [name] };
        files.push(name);
      }
    }
  } else if (
    item.type === "command_execution" &&
    TERMINAL.has(item.status) &&
    item.output !== undefined
  ) {
    const count = testsFromOutput(item.output);
    if (count !== undefined && !sameTests(tests, count)) {
      tests = count;
      delta.tests = tests;
    }
  }
  if (Object.keys(delta).length === 1) return undefined;

  return {
    progress: {
      ...(previous?.setupStatus ? { setupStatus: previous.setupStatus } : {}),
      ...(previous?.liveUsage ? { liveUsage: previous.liveUsage } : {}),
      ...(activity ?? {
        ...(previous?.activeActivity ? { activeActivity: previous.activeActivity } : {}),
        ...(previous?.recentActivities ? { recentActivities: previous.recentActivities } : {}),
        ...(previous?.latestThoughtSummary
          ? { latestThoughtSummary: previous.latestThoughtSummary }
          : {}),
      }),
      revision: delta.revision,
      ...(steps === undefined ? {} : { steps }),
      ...(stepsBefore > 0 ? { stepsBefore } : {}),
      ...(stepsAfter > 0 ? { stepsAfter } : {}),
      ...(tests === undefined ? {} : { tests }),
      files,
      ...(filesTruncated ? { filesTruncated: true as const } : {}),
      ...(filesOutside > 0 ? { filesOutside } : {}),
    },
    delta,
  };
};
