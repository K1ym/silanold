import {
  silanBotRunnerInstanceId,
  type SilanBotId,
  type SilanBotRunner,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanMemoryId,
  SilanRevision,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type {
  SilanRunActivity,
  SilanRunRecovery,
  SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";

import type { SilanFlowerStage } from "./silanFlowerMotion.logic";
import { redactSilanInternalText } from "./silanTraceHumanize.logic";

export interface SilanReasoningSegmentInput {
  readonly id?: string;
  readonly round?: number;
  readonly text: string;
  readonly truncated?: boolean;
  readonly durationMs?: number;
  readonly afterActivityIndex?: number;
}

export interface SilanLiveToolInput {
  readonly id: string;
  readonly tool: string;
  readonly targetLabel?: string;
  readonly status: "running" | "done" | "error";
  readonly durationMs?: number;
  readonly error?: string;
}

export type SilanTraceVerbKind =
  | "checkingMemory"
  | "checkedMemory"
  | "savedMemory"
  | "savedRemembrance"
  | "revisedMemory"
  | "checkedUnderstanding"
  | "recordedUnderstanding"
  | "revisedUnderstanding"
  | "retractedUnderstanding"
  | "updatedRule"
  | "blockedInference"
  | "unblockedInference"
  | "readingNote"
  | "writingNote"
  | "readNote"
  | "createdNote"
  | "updatedNote"
  | "readingFile"
  | "readFile"
  | "searchingNotes"
  | "searchedNotes"
  | "searchingTopics"
  | "searchedTopics"
  | "searchingRecords"
  | "searchedRecords"
  | "draftingBot"
  | "draftedBot"
  | "dispatchingTask"
  | "dispatchedTask"
  | "checkedTask"
  | "cancelledTask"
  | "verifiedTask"
  | "recordedJudgement"
  | "completedSubtask"
  | "failedSubtask"
  | "updatedSpace"
  | "updatedMatter"
  | "renamedTopic"
  | "callingTool"
  | "calledTool"
  | "failedTool"
  | "skippedMemoryBySetting";

// Saves the user's own "don't remember" settings refused: an honest outcome, never a failure.
const MEMORY_SAVE_SKIPPED_BY_SETTING: ReadonlySet<string> = new Set([
  "offLimits",
  "recordingBlocked",
]);

export function isMemorySaveSkippedBySetting(tool: string, error: string | undefined): boolean {
  return tool === "saveMemory" && error !== undefined && MEMORY_SAVE_SKIPPED_BY_SETTING.has(error);
}

export type SilanTraceSpaceScope =
  | { readonly kind: "global" }
  | { readonly kind: "space"; readonly spaceId?: string | undefined; readonly title: string };

export interface SilanTraceMemorySource {
  readonly kind: "memory";
  readonly memoryId: SilanMemoryId;
  readonly revision: SilanRevision;
  readonly label: string;
  readonly origin: "userStated" | "silanInferred" | "thirdPartyClaim";
  readonly dateLabel: string;
  readonly quote: string;
  readonly fromTopicTitle?: string;
  readonly spaceScope?: SilanTraceSpaceScope;
  readonly canPause: boolean;
}

export type SilanTracePillTarget =
  | {
      readonly kind: "note";
      readonly objectId?: SilanWorkObjectId;
      readonly label: string;
    }
  | {
      readonly kind: "memory";
      readonly label: string;
      readonly source?: SilanTraceMemorySource;
    }
  | {
      readonly kind: "understanding";
      readonly label: string;
      readonly source?: SilanTraceMemorySource;
    }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly label: string;
      readonly line?: number;
      readonly page?: number;
      readonly byteRange?: { readonly start: number; readonly end: number };
      readonly isMaterialAttachment: boolean;
    }
  | {
      readonly kind: "bot";
      readonly label: string;
      readonly botId?: SilanBotId;
      readonly workId?: SilanWorkId;
      readonly avatarSeed?: string;
      readonly summary?: string;
      readonly runnerInstanceId?: string;
    }
  | {
      readonly kind: "space";
      readonly label: string;
      readonly spaceId?: string;
    }
  | {
      readonly kind: "matter";
      readonly label: string;
    }
  | {
      readonly kind: "inline";
      readonly drawerKey: string;
      readonly label: string;
      readonly detailKind: "notes" | "topics" | "tool" | "error";
      readonly toolName?: string;
      readonly errorText?: string;
    };

export type SilanTraceItem =
  | {
      readonly kind: "thought";
      readonly key: string;
      readonly text: string;
    }
  | {
      readonly kind: "hiddenReasoning";
      readonly key: string;
    }
  | {
      readonly kind: "plan";
      readonly key: string;
      readonly steps: ReadonlyArray<{
        readonly step: string;
        readonly status: "pending" | "in_progress" | "done";
      }>;
    }
  | {
      readonly kind: "step";
      readonly key: string;
      readonly status: "running" | "done" | "error";
      readonly verb: SilanTraceVerbKind;
      readonly pill?: SilanTracePillTarget;
      readonly durationSeconds?: string;
    }
  | {
      readonly kind: "recovery";
      readonly key: string;
      readonly recovered: SilanRunRecovery;
    }
  | {
      readonly kind: "budget";
      readonly key: string;
    };

export interface SilanTraceSummaryMetrics {
  readonly readCount: number;
  readonly searchCount: number;
  readonly wroteNote: boolean;
  readonly savedMemory: boolean;
  readonly updatedUnderstanding: boolean;
  readonly updatedSpace: boolean;
  readonly updatedMatter: boolean;
  readonly draftedBotName: string | null;
  readonly dispatchedTask: boolean;
  readonly otherToolCount: number;
  readonly failedToolCount: number;
}

export interface SilanTurnTraceProjection {
  readonly stage: SilanFlowerStage;
  readonly hasThinking: boolean;
  readonly thinkingSeconds: string | null;
  readonly totalSeconds: string | null;
  readonly isPureGreeting: boolean;
  readonly canExpand: boolean;
  readonly preSpeechHint:
    | { readonly kind: "step"; readonly text: string }
    | { readonly kind: "thoughtHeading"; readonly text: string }
    | { readonly kind: "verbTarget"; readonly verb: SilanTraceVerbKind; readonly target?: string }
    | null;
  readonly metrics: SilanTraceSummaryMetrics;
  readonly items: ReadonlyArray<SilanTraceItem>;
}

export const PAGINATED_DOC_EXT_RE = /\.(?:pdf|docx?|pptx?|xlsx?|odt|odp|ods|epub)$/iu;

export function parseFileTarget(rawName: string): {
  readonly cleanPath: string;
  readonly line?: number;
  readonly lineSuffix?: string;
  readonly page?: number;
  readonly pageSuffix?: string;
} {
  const trimmed = rawName.trim();

  const cnPageMatch =
    /^(.*?)(?::|\s*·\s*|\s*[（(]|\s+)第\s*(\d+)(?:\s*[–-]\s*(\d+))?\s*页[)）]?$/u.exec(trimmed);
  if (cnPageMatch) {
    const cleanPath = (cnPageMatch[1] ?? trimmed).trim();
    const startPage = Number.parseInt(cnPageMatch[2] ?? "", 10);
    const endPage = cnPageMatch[3];
    if (!Number.isNaN(startPage) && startPage > 0) {
      const pageSuffix = endPage ? `第 ${startPage}–${endPage} 页` : `第 ${startPage} 页`;
      return { cleanPath, page: startPage, pageSuffix };
    }
  }

  const enPageMatch =
    /^(.*?)(?:#page=(\d+)|(?::|\s*·\s*|\s*\()(?:pp?\.?\s*|pages?\s+)(\d+)(?:\s*[–-]\s*(?:p\.?\s*)?(\d+))?\)?)$/iu.exec(
      trimmed,
    );
  if (enPageMatch) {
    const cleanPath = (enPageMatch[1] ?? trimmed).trim();
    const startPage = Number.parseInt(enPageMatch[2] ?? enPageMatch[3] ?? "", 10);
    const endPage = enPageMatch[4];
    if (!Number.isNaN(startPage) && startPage > 0) {
      const pageSuffix = endPage ? `p.${startPage}–${endPage}` : `p.${startPage}`;
      return { cleanPath, page: startPage, pageSuffix };
    }
  }

  const lineMatch = /^(.*?)(?::(L?)(\d+)(?:-L?(\d+))?|\s*·\s*(L)(\d+)(?:[–-](\d+))?)$/u.exec(
    trimmed,
  );
  if (!lineMatch) return { cleanPath: trimmed };
  const cleanPath = (lineMatch[1] ?? trimmed).trim();
  const explicitLineMarker = Boolean(lineMatch[2] || lineMatch[5]);
  const startNum = Number.parseInt(lineMatch[3] ?? lineMatch[6] ?? "", 10);
  const endNum = lineMatch[4] ?? lineMatch[7];
  if (Number.isNaN(startNum) || startNum <= 0) return { cleanPath };
  if (!explicitLineMarker && PAGINATED_DOC_EXT_RE.test(cleanPath)) {
    const pageSuffix = endNum ? `p.${startNum}–${endNum}` : `p.${startNum}`;
    return { cleanPath, page: startNum, pageSuffix };
  }
  const lineSuffix = endNum ? `L${startNum}–${endNum}` : `L${startNum}`;
  return { cleanPath, line: startNum, lineSuffix };
}

export const MUTATION_TOOL_DUPLICATES: ReadonlySet<string> = new Set([
  "changeMemory",
  "changeUnderstanding",
  "proposeWorkingRule",
  "changeSpace",
  "proposeSpace",
  "changeMatter",
  "createNote",
  "createNoteDatabase",
  "appendToNote",
  "insertNoteMedia",
  "upsertNoteDatabaseRows",
  "proposeBot",
  "updatePlan",
  "setConversationTitle",
]);

export function mapToolNameToStep(tool: string): {
  readonly verb: SilanTraceVerbKind;
  readonly preSpeechVerb: SilanTraceVerbKind;
  readonly bucket: "read" | "search" | "dispatch" | "other";
} {
  switch (tool) {
    case "listUnderstanding":
      return {
        verb: "checkedUnderstanding",
        preSpeechVerb: "checkingMemory",
        bucket: "read",
      };
    case "readNote":
      return { verb: "readNote", preSpeechVerb: "readingNote", bucket: "read" };
    case "createNote":
    case "createNoteDatabase":
      return { verb: "createdNote", preSpeechVerb: "writingNote", bucket: "other" };
    case "appendToNote":
    case "insertNoteMedia":
    case "upsertNoteDatabaseRows":
    case "replaceNoteMarkdown":
    case "updateNote":
    case "moveNote":
    case "setNoteLifecycle":
    case "updateNoteBlocks":
    case "deleteNoteBlocks":
    case "moveNoteBlocks":
      return { verb: "updatedNote", preSpeechVerb: "writingNote", bucket: "other" };
    case "readWorkFile":
    case "inspectMaterial":
      return { verb: "readFile", preSpeechVerb: "readingFile", bucket: "read" };
    case "findNotes":
    case "searchNotes":
      return { verb: "searchedNotes", preSpeechVerb: "searchingNotes", bucket: "search" };
    case "findConversations":
    case "searchConversations":
      return { verb: "searchedTopics", preSpeechVerb: "searchingTopics", bucket: "search" };
    case "listMatters":
    case "recallToolResult":
    case "webSearch":
      return { verb: "searchedRecords", preSpeechVerb: "searchingRecords", bucket: "search" };
    case "proposeBot":
      return { verb: "draftedBot", preSpeechVerb: "draftingBot", bucket: "dispatch" };
    case "proposeWork":
    case "startWork":
    case "delegateSubtask":
      return { verb: "dispatchedTask", preSpeechVerb: "dispatchingTask", bucket: "dispatch" };
    case "checkWork":
      return { verb: "checkedTask", preSpeechVerb: "callingTool", bucket: "other" };
    case "cancelWork":
      return { verb: "cancelledTask", preSpeechVerb: "callingTool", bucket: "other" };
    case "verifyWork":
      return { verb: "verifiedTask", preSpeechVerb: "callingTool", bucket: "other" };
    case "recordJudgement":
      return { verb: "recordedJudgement", preSpeechVerb: "callingTool", bucket: "other" };
    case "setConversationTitle":
      return { verb: "renamedTopic", preSpeechVerb: "callingTool", bucket: "other" };
    default:
      return { verb: "calledTool", preSpeechVerb: "callingTool", bucket: "other" };
  }
}

export function formatNoteTargetTitle(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  return clean.startsWith("《") && clean.endsWith("》") ? clean : `《${clean}》`;
}

export function formatReasoningThoughtText(raw: string, truncated?: boolean): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (truncated && !trimmed.endsWith("…")) {
    return `${trimmed}…`;
  }
  return trimmed;
}

export function resolveRawThinkingDurationMs(input: {
  readonly thinkingDurationMs?: number | undefined;
  readonly hasThinking: boolean;
  readonly persistedReasoningEntries: ReadonlyArray<
    Extract<SilanRunActivity, { kind: "reasoning" }>
  >;
  readonly explicitReasoningSegments: ReadonlyArray<SilanReasoningSegmentInput>;
  readonly hasLiveUnpersistedReasoning: boolean;
  readonly liveReasoningElapsedMs?: number | undefined;
  readonly activity: ReadonlyArray<SilanRunActivity>;
  readonly usage: SilanRunSummary["usage"];
}): number | undefined {
  let persistedReasoningDurationMs = 0;
  let hasPersistedReasoningDuration = false;
  for (const entry of input.persistedReasoningEntries) {
    if (entry.durationMs !== undefined && entry.durationMs > 0) {
      persistedReasoningDurationMs += entry.durationMs;
      hasPersistedReasoningDuration = true;
    }
  }
  if (!hasPersistedReasoningDuration) {
    for (const seg of input.explicitReasoningSegments) {
      if (seg.durationMs !== undefined && seg.durationMs > 0) {
        persistedReasoningDurationMs += seg.durationMs;
        hasPersistedReasoningDuration = true;
      }
    }
  }
  const liveRoundMs =
    input.hasLiveUnpersistedReasoning &&
    input.liveReasoningElapsedMs !== undefined &&
    input.liveReasoningElapsedMs > 0
      ? input.liveReasoningElapsedMs
      : 0;
  const summedReasoningDurationMs =
    hasPersistedReasoningDuration || liveRoundMs > 0
      ? persistedReasoningDurationMs + liveRoundMs
      : undefined;

  let summedToolDurationMs = 0;
  for (const entry of input.activity) {
    if (
      (entry.kind === "tool" ||
        entry.kind === "inspection" ||
        entry.kind === "note" ||
        entry.kind === "bot" ||
        entry.kind === "subtask") &&
      entry.durationMs !== undefined &&
      entry.durationMs > 0
    ) {
      summedToolDurationMs += entry.durationMs;
    }
  }
  const fallbackFirstTokenMs =
    input.usage?.firstTokenMs !== undefined
      ? summedToolDurationMs > 0 && summedToolDurationMs < input.usage.firstTokenMs
        ? input.usage.firstTokenMs - summedToolDurationMs
        : input.usage.firstTokenMs
      : undefined;

  return (
    input.thinkingDurationMs ??
    summedReasoningDurationMs ??
    (input.hasThinking
      ? (fallbackFirstTokenMs ??
        (input.usage?.durationMs !== undefined && input.usage.durationMs > 0
          ? Math.round(input.usage.durationMs * 0.45)
          : undefined))
      : undefined)
  );
}

export function buildTraceToolPill(input: {
  readonly tool: string;
  readonly target: string | undefined;
  readonly drawerPrefix: string;
  readonly errorText?: string | undefined;
  readonly materialSet: ReadonlySet<string>;
  readonly findReferencedNote: (
    targetTitle?: string,
  ) => Pick<SilanNotePage, "id" | "title"> | undefined;
  readonly findRelevantUnderstanding: () => SilanTraceMemorySource | undefined;
  readonly findRelevantMemory: () => SilanTraceMemorySource | undefined;
  readonly bots: ReadonlyArray<{
    readonly id: SilanBotId;
    readonly name: string;
    readonly summary: string;
    readonly avatar: { readonly seed: string };
    readonly defaultRunner: SilanBotRunner;
  }>;
  readonly anchoredWorks: ReadonlyArray<SilanWork>;
}): SilanTracePillTarget | undefined {
  const { tool, target, drawerPrefix, errorText } = input;
  if (errorText !== undefined) {
    // Raw tool names, error codes, ids, and hosts stay out of the label; the drawer explains
    // the failure in plain language from `errorText`.
    return {
      kind: "inline",
      drawerKey: drawerPrefix,
      label: target ? redactSilanInternalText(target) : "",
      detailKind: "error",
      toolName: tool,
      errorText,
    };
  }
  if (tool === "readWorkFile" || tool === "inspectMaterial") {
    if (!target) return undefined;
    const parsed = parseFileTarget(target);
    const suffix = parsed.pageSuffix ?? parsed.lineSuffix;
    const label = suffix ? `${parsed.cleanPath} · ${suffix}` : parsed.cleanPath;
    return {
      kind: "file",
      path: parsed.cleanPath,
      label,
      ...(parsed.line !== undefined ? { line: parsed.line } : {}),
      ...(parsed.page !== undefined ? { page: parsed.page } : {}),
      isMaterialAttachment:
        tool === "inspectMaterial" ||
        input.materialSet.has(target) ||
        input.materialSet.has(parsed.cleanPath),
    };
  }
  if (
    tool === "readNote" ||
    tool === "createNote" ||
    tool === "createNoteDatabase" ||
    tool === "appendToNote" ||
    tool === "insertNoteMedia" ||
    tool === "upsertNoteDatabaseRows" ||
    tool === "replaceNoteMarkdown" ||
    tool === "updateNote"
  ) {
    const refNote = input.findReferencedNote(target);
    const rawTitle = target?.trim() || refNote?.title.trim() || "";
    if (!refNote && !rawTitle) return undefined;
    return {
      kind: "note",
      ...(refNote ? { objectId: refNote.id } : {}),
      label: formatNoteTargetTitle(rawTitle),
    };
  }
  if (tool === "listUnderstanding") {
    const source = input.findRelevantUnderstanding();
    const memSource = !source ? input.findRelevantMemory() : undefined;
    if (source) {
      return { kind: "understanding", label: source.label, source };
    }
    if (memSource) {
      return { kind: "memory", label: memSource.label, source: memSource };
    }
    return { kind: "understanding", label: target?.trim() ?? "" };
  }
  if (tool === "findNotes" || tool === "searchNotes") {
    return {
      kind: "inline",
      drawerKey: drawerPrefix,
      label: target?.trim() ?? "",
      detailKind: "notes",
      toolName: tool,
    };
  }
  if (tool === "findConversations" || tool === "searchConversations") {
    return {
      kind: "inline",
      drawerKey: drawerPrefix,
      label: target?.trim() ?? "",
      detailKind: "topics",
      toolName: tool,
    };
  }
  if (tool === "proposeBot") {
    const bot = target ? input.bots.find((b) => b.name === target) : undefined;
    if (!target && !bot) return undefined;
    return {
      kind: "bot",
      label: bot?.name ?? target ?? "",
      ...(bot
        ? (() => {
            const runnerInstanceId = silanBotRunnerInstanceId(bot.defaultRunner);
            return {
              botId: bot.id,
              avatarSeed: bot.avatar.seed,
              summary: bot.summary,
              ...(runnerInstanceId ? { runnerInstanceId } : {}),
            };
          })()
        : {}),
    };
  }
  if (tool === "proposeWork" || tool === "startWork" || tool === "delegateSubtask") {
    const work =
      (target ? input.anchoredWorks.find((w) => w.title === target) : undefined) ??
      input.anchoredWorks[0];
    const bot = work?.botId ? input.bots.find((b) => b.id === work.botId) : undefined;
    if (work) {
      return {
        kind: "bot",
        label: bot ? `${bot.name} · ${work.title}` : work.title,
        workId: work.id,
        ...(bot ? { botId: bot.id, avatarSeed: bot.avatar.seed } : {}),
      };
    }
    if (target) {
      return {
        kind: "inline",
        drawerKey: drawerPrefix,
        label: target,
        detailKind: "tool",
        toolName: tool,
      };
    }
    return undefined;
  }
  const mapped = mapToolNameToStep(tool);
  if (target || mapped.verb === "calledTool") {
    return {
      kind: "inline",
      drawerKey: drawerPrefix,
      label: target ?? tool,
      detailKind: "tool",
      toolName: tool,
    };
  }
  return undefined;
}
