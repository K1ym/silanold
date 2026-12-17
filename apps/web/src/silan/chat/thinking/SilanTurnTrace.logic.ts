import {
  silanBotRunnerInstanceId,
  type SilanBotId,
  type SilanBotRunner,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type {
  SilanRunActivity,
  SilanRunRecovery,
  SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";

import {
  formatShortSilanMonthDay,
  shortenSilanMemoryLabel,
} from "../../../components/silan/SilanConversation.logic";
import {
  extractLatestSilanThoughtHeading,
  formatTraceDurationSeconds,
  resolveSilanFlowerStage,
} from "./silanFlowerMotion.logic";
import {
  buildTraceToolPill,
  formatNoteTargetTitle,
  formatReasoningThoughtText,
  isMemorySaveSkippedBySetting,
  mapToolNameToStep,
  MUTATION_TOOL_DUPLICATES,
  parseFileTarget,
  resolveRawThinkingDurationMs,
  type SilanLiveToolInput,
  type SilanReasoningSegmentInput,
  type SilanTraceItem,
  type SilanTraceMemorySource,
  type SilanTracePillTarget,
  type SilanTraceSpaceScope,
  type SilanTraceSummaryMetrics,
  type SilanTraceVerbKind,
  type SilanTurnTraceProjection,
} from "./silanTraceToolMap.logic";

export {
  extractLatestSilanThoughtHeading,
  sliceSilanCodePoints,
  stepSilanStreamBuffer,
  type SilanFlowerStage,
} from "./silanFlowerMotion.logic";

export type {
  SilanLiveToolInput,
  SilanReasoningSegmentInput,
  SilanTraceItem,
  SilanTraceMemorySource,
  SilanTracePillTarget,
  SilanTraceSpaceScope,
  SilanTraceSummaryMetrics,
  SilanTraceVerbKind,
  SilanTurnTraceProjection,
};

export function projectSilanTurnTrace(input: {
  readonly run: Pick<
    SilanRunSummary,
    "status" | "failure" | "activity" | "usage" | "materialNames" | "memoryUses"
  >;
  readonly hasVisibleText: boolean;
  readonly bufferDraining: boolean;
  readonly hideBudgetOutcome?: boolean;
  readonly conversationId?: SilanConversationId;
  readonly messageCreatedAt?: string;
  readonly nextMessageCreatedAt?: string;
  readonly combinedText?: string;
  readonly notes?: ReadonlyArray<Pick<SilanNotePage, "id" | "title">>;
  readonly memories?: ReadonlyArray<
    Pick<
      SilanMemoryEntry,
      | "id"
      | "revision"
      | "body"
      | "kind"
      | "origin"
      | "status"
      | "scope"
      | "conversationId"
      | "createdAt"
      | "updatedAt"
    >
  >;
  readonly bots?: ReadonlyArray<{
    readonly id: SilanBotId;
    readonly name: string;
    readonly summary: string;
    readonly avatar: { readonly seed: string };
    readonly defaultRunner: SilanBotRunner;
  }>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork>;
  readonly conversationTitles?: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById?: ReadonlyMap<string, { readonly title: string }>;
  readonly canPauseMemory?: boolean;
  readonly retainedPausedEntityKeys?: ReadonlySet<string> | undefined;
  readonly reasoningText?: string;
  readonly liveReasoningRound?: number;
  readonly liveReasoningElapsedMs?: number;
  readonly reasoningSegments?: ReadonlyArray<SilanReasoningSegmentInput>;
  readonly thinkingDurationMs?: number;
  readonly liveTools?: ReadonlyArray<SilanLiveToolInput>;
}): SilanTurnTraceProjection {
  const stage = resolveSilanFlowerStage({
    runStatus: input.run.status,
    hasVisibleText: input.hasVisibleText,
    bufferDraining: input.bufferDraining,
  });

  const activity = input.run.activity ?? [];
  const notes = input.notes ?? [];
  const memories = input.memories ?? [];
  const bots = input.bots ?? [];
  const anchoredWorks = input.anchoredWorks ?? [];
  const materialSet = new Set(input.run.materialNames);
  const combinedText = input.combinedText ?? "";

  const persistedReasoningEntries = activity.filter(
    (entry): entry is Extract<SilanRunActivity, { kind: "reasoning" }> =>
      entry.kind === "reasoning" && entry.text.trim().length > 0,
  );
  const persistedReasoningRounds = new Set(persistedReasoningEntries.map((entry) => entry.round));
  const liveReasoningText = input.reasoningText
    ? formatReasoningThoughtText(input.reasoningText)
    : "";
  const hasLiveUnpersistedReasoning =
    liveReasoningText.length > 0 &&
    (input.liveReasoningRound === undefined ||
      !persistedReasoningRounds.has(input.liveReasoningRound));

  const hasPlan = activity.some((entry) => entry.kind === "plan" && entry.steps.length > 0);
  const explicitReasoningSegments =
    persistedReasoningEntries.length === 0 &&
    input.reasoningSegments &&
    input.reasoningSegments.length > 0
      ? input.reasoningSegments.filter((seg) => seg.text.trim().length > 0)
      : [];
  const hasVisibleReasoning =
    persistedReasoningEntries.length > 0 ||
    hasLiveUnpersistedReasoning ||
    explicitReasoningSegments.length > 0 ||
    hasPlan;
  const reasoningTokens = input.run.usage?.reasoningTokens ?? 0;
  const hasHiddenReasoningOnly = reasoningTokens > 0 && !hasVisibleReasoning;
  const hasThinking = hasVisibleReasoning || reasoningTokens > 0;

  const rawThinkingMs = resolveRawThinkingDurationMs({
    thinkingDurationMs: input.thinkingDurationMs,
    hasThinking,
    persistedReasoningEntries,
    explicitReasoningSegments,
    hasLiveUnpersistedReasoning,
    liveReasoningElapsedMs: input.liveReasoningElapsedMs,
    activity,
    usage: input.run.usage,
  });
  const thinkingSeconds = hasThinking ? formatTraceDurationSeconds(rawThinkingMs) : null;
  const totalSeconds = formatTraceDurationSeconds(input.run.usage?.durationMs);

  let readCount = 0;
  let searchCount = 0;
  let wroteNote = false;
  let savedMemory = false;
  let updatedUnderstanding = false;
  let updatedSpace = false;
  let updatedMatter = false;
  let draftedBotName: string | null = null;
  let dispatchedTask = false;
  let otherToolCount = 0;
  let failedToolCount = 0;
  let recovered: SilanRunRecovery | undefined;

  const withinTurnWindow = (updatedAt: string) => {
    if (!input.messageCreatedAt) return true;
    return (
      updatedAt >= input.messageCreatedAt &&
      (input.nextMessageCreatedAt === undefined || updatedAt <= input.nextMessageCreatedAt)
    );
  };

  const resolveSpaceIdByTitle = (rawTitle: string): string | undefined => {
    const clean = rawTitle.trim();
    if (!clean || !input.spacesById) return undefined;
    for (const [id, space] of input.spacesById) {
      if (space.title.trim() === clean) return id;
    }
    return undefined;
  };

  const toTraceMemorySource = (candidate: (typeof memories)[number]): SilanTraceMemorySource => {
    const dateLabel = formatShortSilanMonthDay(candidate.createdAt);
    const fromTopicTitle = candidate.conversationId
      ? input.conversationTitles?.get(candidate.conversationId)
      : undefined;
    const spaceId =
      candidate.scope.kind === "space" || candidate.scope.kind === "botInSpace"
        ? candidate.scope.spaceId
        : candidate.scope.kind === "conversation"
          ? (candidate.scope.spaceId ?? null)
          : null;
    const spaceTitle = spaceId ? input.spacesById?.get(spaceId)?.title : undefined;
    const spaceScope: SilanTraceSpaceScope =
      spaceId && spaceTitle ? { kind: "space", spaceId, title: spaceTitle } : { kind: "global" };
    const origin: SilanTraceMemorySource["origin"] =
      candidate.origin === "userStated"
        ? "userStated"
        : candidate.origin === "thirdPartyClaim"
          ? "thirdPartyClaim"
          : "silanInferred";
    return {
      kind: "memory",
      memoryId: candidate.id,
      revision: candidate.revision,
      label: shortenSilanMemoryLabel(candidate.body, dateLabel),
      origin,
      dateLabel,
      quote: candidate.body,
      ...(fromTopicTitle ? { fromTopicTitle } : {}),
      spaceScope,
      canPause: Boolean(input.canPauseMemory),
    };
  };

  const isEligibleMemory = (m: (typeof memories)[number]) =>
    m.status === "active" ||
    (m.status === "paused" && input.retainedPausedEntityKeys?.has(`memory:${m.id}`) === true);

  const findRelevantMemory = (): SilanTraceMemorySource | undefined => {
    const usedMemoryIds = new Set(
      (input.run.memoryUses ?? []).flatMap((use) =>
        use.memoryId !== undefined ? [use.memoryId] : [],
      ),
    );
    const candidate =
      memories.find(
        (m) =>
          isEligibleMemory(m) &&
          (usedMemoryIds.has(m.id) ||
            (input.conversationId !== undefined &&
              m.conversationId === input.conversationId &&
              withinTurnWindow(m.updatedAt))),
      ) ?? memories.find(isEligibleMemory);
    return candidate ? toTraceMemorySource(candidate) : undefined;
  };

  const findRelevantUnderstanding = (): SilanTraceMemorySource | undefined => {
    const understandingEntries = memories.filter(
      (m) => m.kind === "preference" || m.kind === "workingRule",
    );
    const candidate =
      understandingEntries.find(
        (u) =>
          isEligibleMemory(u) &&
          (input.conversationId === undefined || u.conversationId === input.conversationId) &&
          withinTurnWindow(u.updatedAt),
      ) ?? understandingEntries.find(isEligibleMemory);
    return candidate ? toTraceMemorySource(candidate) : undefined;
  };

  const findReferencedNote = (
    targetTitle?: string,
  ): Pick<SilanNotePage, "id" | "title"> | undefined => {
    if (targetTitle) {
      const normalized = targetTitle.trim().replace(/^《|》$/gu, "");
      const exact = notes.find((page) => page.title.trim() === normalized);
      if (exact) return exact;
    }
    for (const page of notes) {
      const clean = page.title.trim();
      if (clean && (combinedText.includes(`《${clean}》`) || combinedText.includes(`@${clean}`))) {
        return page;
      }
    }
    return targetTitle ? undefined : notes[0];
  };

  const buildToolPill = (
    tool: string,
    target: string | undefined,
    drawerPrefix: string,
    errorText?: string,
  ) =>
    buildTraceToolPill({
      tool,
      target,
      drawerPrefix,
      errorText,
      materialSet,
      findReferencedNote,
      findRelevantUnderstanding,
      findRelevantMemory,
      bots,
      anchoredWorks,
    });

  const hasStructuredOutcomeKind = new Set<SilanRunActivity["kind"]>();
  for (const entry of activity) {
    if (
      entry.kind !== "tool" &&
      entry.kind !== "inspection" &&
      entry.kind !== "recovery" &&
      entry.kind !== "reasoning"
    ) {
      hasStructuredOutcomeKind.add(entry.kind);
    }
  }

  const items: SilanTraceItem[] = [];
  const leadingSegments = explicitReasoningSegments.filter(
    (seg) => seg.afterActivityIndex === undefined || seg.afterActivityIndex < 0,
  );
  for (let i = 0; i < leadingSegments.length; i += 1) {
    const text = formatReasoningThoughtText(
      leadingSegments[i]!.text,
      leadingSegments[i]!.truncated,
    );
    if (text) {
      items.push({
        kind: "thought",
        key: `thought-lead-${leadingSegments[i]!.id ?? i}`,
        text,
      });
    }
  }

  const inspectionItemIndexByPath = new Map<
    string,
    { index: number; minStart?: number; maxEnd?: number; totalDurationMs: number }
  >();

  for (let index = 0; index < activity.length; index += 1) {
    const entry = activity[index]!;
    switch (entry.kind) {
      case "reasoning": {
        const text = formatReasoningThoughtText(entry.text, entry.truncated);
        if (text) {
          items.push({
            kind: "thought",
            key: `thought-act-${index}-r${entry.round}`,
            text,
          });
        }
        break;
      }
      case "recovery": {
        recovered = entry.recovered;
        break;
      }
      case "budget": {
        if (!input.hideBudgetOutcome) {
          items.push({ kind: "budget", key: `budget-${index}` });
        }
        break;
      }
      case "plan": {
        if (entry.steps.length > 0) {
          items.push({ kind: "plan", key: `plan-${index}`, steps: entry.steps });
        }
        break;
      }
      case "inspection": {
        const parsed = parseFileTarget(entry.name);
        const existing = inspectionItemIndexByPath.get(parsed.cleanPath);
        const rangeStart = entry.range?.start;
        const rangeEnd = entry.range?.end;
        const entryDurationMs = entry.durationMs ?? 0;
        if (!existing) {
          readCount += 1;
          const hasBytes =
            rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart;
          const byteRange = hasBytes ? { start: rangeStart, end: rangeEnd } : undefined;
          const locSuffix = parsed.pageSuffix ?? parsed.lineSuffix;
          const suffix = locSuffix
            ? ` · ${locSuffix}`
            : byteRange
              ? ` · ${byteRange.start}–${byteRange.end} B`
              : "";
          const itemIdx = items.length;
          inspectionItemIndexByPath.set(parsed.cleanPath, {
            index: itemIdx,
            ...(byteRange ? { minStart: byteRange.start, maxEnd: byteRange.end } : {}),
            totalDurationMs: entryDurationMs,
          });
          const inspectDuration = formatTraceDurationSeconds(
            entryDurationMs > 0 ? entryDurationMs : undefined,
          );
          items.push({
            kind: "step",
            key: `inspect-${index}-${parsed.cleanPath}`,
            status: "done",
            verb: "readFile",
            pill: {
              kind: "file",
              path: parsed.cleanPath,
              label: `${parsed.cleanPath}${suffix}`,
              ...(parsed.line !== undefined ? { line: parsed.line } : {}),
              ...(parsed.page !== undefined ? { page: parsed.page } : {}),
              ...(byteRange ? { byteRange } : {}),
              isMaterialAttachment:
                materialSet.has(entry.name) || materialSet.has(parsed.cleanPath),
            },
            ...(inspectDuration !== null ? { durationSeconds: inspectDuration } : {}),
          });
        } else {
          existing.totalDurationMs += entryDurationMs;
          const nextDuration = formatTraceDurationSeconds(
            existing.totalDurationMs > 0 ? existing.totalDurationMs : undefined,
          );
          if (rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart) {
            const minStart =
              existing.minStart === undefined
                ? rangeStart
                : Math.min(existing.minStart, rangeStart);
            const maxEnd =
              existing.maxEnd === undefined ? rangeEnd : Math.max(existing.maxEnd, rangeEnd);
            existing.minStart = minStart;
            existing.maxEnd = maxEnd;
          }
          const prev = items[existing.index];
          if (prev?.kind === "step" && prev.pill?.kind === "file") {
            const hasMergedBytes =
              existing.minStart !== undefined &&
              existing.maxEnd !== undefined &&
              existing.maxEnd > existing.minStart;
            const locSuffix = parsed.pageSuffix ?? parsed.lineSuffix;
            const suffix = locSuffix
              ? ` · ${locSuffix}`
              : prev.pill.page !== undefined || prev.pill.line !== undefined
                ? prev.pill.label.slice(parsed.cleanPath.length)
                : hasMergedBytes
                  ? ` · ${existing.minStart}–${existing.maxEnd} B`
                  : "";
            items[existing.index] = {
              ...prev,
              pill: {
                ...prev.pill,
                label: `${parsed.cleanPath}${suffix}`,
                ...(parsed.page !== undefined ? { page: parsed.page } : {}),
                ...(parsed.line !== undefined ? { line: parsed.line } : {}),
                ...(hasMergedBytes
                  ? { byteRange: { start: existing.minStart!, end: existing.maxEnd! } }
                  : {}),
              },
              ...(nextDuration !== null ? { durationSeconds: nextDuration } : {}),
            };
          }
        }
        break;
      }
      case "note": {
        wroteNote = true;
        const page = notes.find((n) => n.id === entry.objectId);
        const title = entry.title?.trim() || page?.title.trim() || "";
        const noteDuration = formatTraceDurationSeconds(entry.durationMs);
        items.push({
          kind: "step",
          key: `note-${index}-${entry.objectId}`,
          status: "done",
          verb: entry.tool === "createNote" ? "createdNote" : "updatedNote",
          pill: {
            kind: "note",
            objectId: entry.objectId,
            label: formatNoteTargetTitle(title),
          },
          ...(noteDuration !== null ? { durationSeconds: noteDuration } : {}),
        });
        break;
      }
      case "memory": {
        savedMemory = true;
        const source = findRelevantMemory();
        items.push({
          kind: "step",
          key: `memory-${index}`,
          status: "done",
          verb:
            entry.action === "revise"
              ? "revisedMemory"
              : entry.memoryKind === "commemorative"
                ? "savedRemembrance"
                : "savedMemory",
          pill: {
            kind: "memory",
            label: source?.label ?? "",
            ...(source ? { source } : {}),
          },
        });
        break;
      }
      case "understanding": {
        updatedUnderstanding = true;
        const source = findRelevantUnderstanding();
        const verb: SilanTraceVerbKind =
          {
            record: "recordedUnderstanding" as const,
            revise: "revisedUnderstanding" as const,
            retract: "retractedUnderstanding" as const,
            proposeRule: "updatedRule" as const,
            block: "blockedInference" as const,
            unblock: "unblockedUnderstanding" as never,
          }[entry.action] ?? "unblockedInference";
        items.push({
          kind: "step",
          key: `understanding-${index}`,
          status: "done",
          verb: entry.action === "unblock" ? "unblockedInference" : verb,
          pill: {
            kind: "understanding",
            label: source?.label ?? "",
            ...(source ? { source } : {}),
          },
        });
        break;
      }
      case "space": {
        updatedSpace = true;
        const matchedSpaceId = resolveSpaceIdByTitle(entry.title);
        items.push({
          kind: "step",
          key: `space-${index}`,
          status: "done",
          verb: "updatedSpace",
          pill: {
            kind: "space",
            label: entry.title,
            ...(matchedSpaceId ? { spaceId: matchedSpaceId } : {}),
          },
        });
        break;
      }
      case "matter": {
        const matchedSpaceId = resolveSpaceIdByTitle(entry.title);
        if (matchedSpaceId) {
          updatedSpace = true;
          items.push({
            kind: "step",
            key: `matter-${index}`,
            status: "done",
            verb: "updatedSpace",
            pill: {
              kind: "space",
              label: entry.title,
              spaceId: matchedSpaceId,
            },
          });
        } else {
          updatedMatter = true;
          items.push({
            kind: "step",
            key: `matter-${index}`,
            status: "done",
            verb: "updatedMatter",
            pill: {
              kind: "matter",
              label: entry.title,
            },
          });
        }
        break;
      }
      case "bot": {
        draftedBotName = entry.name;
        const bot = bots.find((b) => b.id === entry.botId);
        const botDuration = formatTraceDurationSeconds(entry.durationMs);
        items.push({
          kind: "step",
          key: `bot-${index}-${entry.botId}`,
          status: "done",
          verb: "draftedBot",
          pill: {
            kind: "bot",
            label: bot?.name ?? entry.name,
            botId: entry.botId,
            ...(bot?.avatar.seed ? { avatarSeed: bot.avatar.seed } : {}),
            ...(bot?.summary ? { summary: bot.summary } : {}),
            ...(bot
              ? (() => {
                  const runnerInstanceId = silanBotRunnerInstanceId(bot.defaultRunner);
                  return runnerInstanceId ? { runnerInstanceId } : {};
                })()
              : {}),
          },
          ...(botDuration !== null ? { durationSeconds: botDuration } : {}),
        });
        break;
      }
      case "subtask": {
        dispatchedTask = true;
        const work = anchoredWorks[0];
        const bot = work?.botId ? bots.find((b) => b.id === work.botId) : undefined;
        const subtaskDuration = formatTraceDurationSeconds(entry.durationMs);
        const pill: SilanTracePillTarget | undefined = work
          ? {
              kind: "bot",
              label: bot ? `${bot.name} · ${work.title}` : work.title,
              workId: work.id,
              ...(bot ? { botId: bot.id, avatarSeed: bot.avatar.seed } : {}),
            }
          : entry.target
            ? {
                kind: "inline",
                drawerKey: `subtask-${index}`,
                label: entry.target,
                detailKind: entry.status === "failed" ? "error" : "tool",
                toolName: "delegateSubtask",
              }
            : undefined;
        items.push({
          kind: "step",
          key: `subtask-${index}`,
          status: entry.status === "completed" ? "done" : "error",
          verb: entry.status === "completed" ? "completedSubtask" : "failedSubtask",
          ...(pill ? { pill } : {}),
          ...(subtaskDuration !== null ? { durationSeconds: subtaskDuration } : {}),
        });
        break;
      }
      case "title": {
        items.push({
          kind: "step",
          key: `title-${index}`,
          status: "done",
          verb: "renamedTopic",
          pill: {
            kind: "inline",
            drawerKey: `title-${index}`,
            label: entry.title,
            detailKind: "tool",
            toolName: "setConversationTitle",
          },
        });
        break;
      }
      case "tool": {
        const toolDuration = formatTraceDurationSeconds(entry.durationMs);
        if (isMemorySaveSkippedBySetting(entry.tool, entry.error)) {
          items.push({
            kind: "step",
            key: `tool-skipped-${index}`,
            status: "done",
            verb: "skippedMemoryBySetting",
            ...(toolDuration !== null ? { durationSeconds: toolDuration } : {}),
          });
          break;
        }
        if (entry.error !== undefined) {
          failedToolCount += 1;
          const errPill = buildToolPill(entry.tool, entry.target, `tool-err-${index}`, entry.error);
          items.push({
            kind: "step",
            key: `tool-err-${index}`,
            status: "error",
            verb: "failedTool",
            ...(errPill ? { pill: errPill } : {}),
            ...(toolDuration !== null ? { durationSeconds: toolDuration } : {}),
          });
          break;
        }
        if (
          MUTATION_TOOL_DUPLICATES.has(entry.tool) &&
          (hasStructuredOutcomeKind.size > 0 || entry.tool === "updatePlan")
        ) {
          break;
        }
        if (entry.tool === "inspectMaterial" && inspectionItemIndexByPath.size > 0) {
          break;
        }

        const mapped = mapToolNameToStep(entry.tool);
        if (mapped.bucket === "read") readCount += 1;
        else if (mapped.bucket === "search") searchCount += 1;
        else if (mapped.bucket === "dispatch") dispatchedTask = true;
        else otherToolCount += 1;

        const drawerPrefix =
          entry.tool === "findNotes" || entry.tool === "searchNotes"
            ? `find-notes-${index}`
            : entry.tool === "findConversations" || entry.tool === "searchConversations"
              ? `find-topics-${index}`
              : `tool-${index}`;
        const pill = buildToolPill(entry.tool, entry.target, drawerPrefix);

        items.push({
          kind: "step",
          key: `tool-${index}-${entry.tool}`,
          status: "done",
          verb: mapped.verb,
          ...(pill ? { pill } : {}),
          ...(toolDuration !== null ? { durationSeconds: toolDuration } : {}),
        });
        break;
      }
    }

    for (let s = 0; s < explicitReasoningSegments.length; s += 1) {
      const seg = explicitReasoningSegments[s]!;
      if (seg.afterActivityIndex === index) {
        const text = formatReasoningThoughtText(seg.text, seg.truncated);
        if (text) {
          items.push({
            kind: "thought",
            key: `thought-after-${index}-${seg.id ?? s}`,
            text,
          });
        }
      }
    }
  }

  if (hasLiveUnpersistedReasoning) {
    items.push({
      kind: "thought",
      key: `thought-live-${input.liveReasoningRound ?? "current"}`,
      text: liveReasoningText,
    });
  }

  for (const live of input.liveTools ?? []) {
    if (live.status === "error" && isMemorySaveSkippedBySetting(live.tool, live.error)) {
      items.push({
        kind: "step",
        key: `live-${live.id}`,
        status: "done",
        verb: "skippedMemoryBySetting",
      });
      continue;
    }
    const mapped = mapToolNameToStep(live.tool);
    const liveDuration = formatTraceDurationSeconds(live.durationMs);
    const pill = buildToolPill(
      live.tool,
      live.targetLabel,
      `live-${live.id}`,
      live.status === "error" ? (live.error ?? "error") : undefined,
    );
    items.push({
      kind: "step",
      key: `live-${live.id}`,
      status: live.status,
      verb:
        live.status === "running"
          ? mapped.preSpeechVerb
          : live.status === "error"
            ? "failedTool"
            : mapped.verb,
      ...(pill ? { pill } : {}),
      ...(liveDuration !== null ? { durationSeconds: liveDuration } : {}),
    });
  }

  if (stage === "settled" && hasHiddenReasoningOnly && items.length > 0) {
    items.unshift({
      kind: "hiddenReasoning",
      key: "hidden-reasoning",
    });
  }

  if (recovered) {
    items.unshift({
      kind: "recovery",
      key: "recovery",
      recovered,
    });
  }

  const preSpeechHint = ((): SilanTurnTraceProjection["preSpeechHint"] => {
    const runningLive = input.liveTools?.findLast((item) => item.status === "running");
    if (runningLive) {
      const mapped = mapToolNameToStep(runningLive.tool);
      const formattedTarget =
        (runningLive.tool === "readNote" ||
          runningLive.tool === "createNote" ||
          runningLive.tool === "appendToNote") &&
        runningLive.targetLabel
          ? formatNoteTargetTitle(runningLive.targetLabel)
          : runningLive.targetLabel;
      return {
        kind: "verbTarget",
        verb: mapped.preSpeechVerb,
        ...(formattedTarget ? { target: formattedTarget } : {}),
      };
    }
    if (hasLiveUnpersistedReasoning) {
      const liveHeading = extractLatestSilanThoughtHeading(liveReasoningText);
      return liveHeading ? { kind: "thoughtHeading", text: liveHeading } : null;
    }
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]!;
      if (item.kind === "thought") {
        const thoughtHeading = extractLatestSilanThoughtHeading(item.text);
        if (thoughtHeading) {
          return { kind: "thoughtHeading", text: thoughtHeading };
        }
        break;
      }
    }
    for (let index = activity.length - 1; index >= 0; index -= 1) {
      const entry = activity[index]!;
      if (entry.kind === "plan") {
        const activeStep =
          entry.steps.find((step) => step.status === "in_progress") ?? entry.steps.at(-1);
        if (activeStep) return { kind: "step", text: activeStep.step };
      }
    }
    return null;
  })();

  const isPureGreeting =
    stage === "settled" &&
    !hasThinking &&
    items.length === 0 &&
    input.run.failure === null &&
    input.run.status === "completed";

  return {
    stage,
    hasThinking,
    thinkingSeconds,
    totalSeconds,
    isPureGreeting,
    canExpand: items.length > 0,
    preSpeechHint,
    metrics: {
      readCount,
      searchCount,
      wroteNote,
      savedMemory,
      updatedUnderstanding,
      updatedSpace,
      updatedMatter,
      draftedBotName,
      dispatchedTask,
      otherToolCount,
      failedToolCount,
    },
    items,
  };
}
