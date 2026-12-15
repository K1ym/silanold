import { silanBotRunnerInstanceId } from "@t3tools/contracts/silan/bots";
import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanSpaceId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry, SilanRunMemoryUse } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import {
  formatShortSilanMonthDay,
  shortenSilanMemoryLabel,
} from "../../../components/silan/SilanConversation.logic";
import { hasSpecificPierreIconForFileName } from "../../../pierre-icons";
import { type SilanCitationEntity, type SilanCitationSpaceScope } from "../stream/SilanEntityChip";

export type SilanNoteVisualIcon =
  | { readonly kind: "file"; readonly pathValue: string }
  | { readonly kind: "noteTable" }
  | { readonly kind: "noteDoc"; readonly pathValue: "note.md" };

const NOTE_TABLE_TITLE_RE =
  /表|台账|账单|预算|明细|矩阵|名单|\b(?:table|sheet|spreadsheet|matrix|ledger|budget|roster)\b/iu;

export function resolveSilanNoteIconEntry(label: string): SilanNoteVisualIcon {
  const raw = label
    .trim()
    .replace(/^《|》$/gu, "")
    .trim();
  const cleanPath = raw.replace(/(?::\d+(?::\d+)?(?:-\d+)?|#L\d+.*)$/u, "");
  if (cleanPath.length > 0 && hasSpecificPierreIconForFileName(cleanPath)) {
    return { kind: "file", pathValue: cleanPath };
  }
  if (NOTE_TABLE_TITLE_RE.test(raw)) {
    return { kind: "noteTable" };
  }
  return { kind: "noteDoc", pathValue: "note.md" };
}

function resolveMemoryEntrySpaceId(entry: Pick<SilanMemoryEntry, "scope">): SilanSpaceId | null {
  switch (entry.scope.kind) {
    case "space":
    case "botInSpace":
      return entry.scope.spaceId;
    case "conversation":
      return entry.scope.spaceId ?? null;
    case "global":
    case "bot":
      return null;
  }
}

export function isHighSignalMemoryUse(use: SilanRunMemoryUse): boolean {
  return (
    use.layer === "L2" ||
    use.accessKind === "written" ||
    use.accessKind === "grantedToBot" ||
    use.crossSpace === true
  );
}

function memoryUseCitationPriority(use: SilanRunMemoryUse): number {
  if (use.accessKind === "written") return 0;
  if (use.accessKind === "grantedToBot") return 1;
  if (use.layer === "L2" && use.crossSpace === true) return 2;
  if (use.layer === "L2") return 3;
  if (use.crossSpace === true) return 4;
  if (use.accessKind === "searched") return 5;
  if (use.layer === "L1") return 6;
  return 7;
}

export const CITATION_GROUP_COLLAPSE_LIMIT = 3;

export function partitionCitationGroupEntities<T>(
  entities: ReadonlyArray<T>,
  expanded: boolean,
  limit: number = CITATION_GROUP_COLLAPSE_LIMIT,
): {
  readonly visible: ReadonlyArray<T>;
  readonly overflowCount: number;
} {
  if (expanded || entities.length <= limit) {
    return { visible: entities, overflowCount: 0 };
  }
  return {
    visible: entities.slice(0, limit),
    overflowCount: entities.length - limit,
  };
}

export function startsNewDay(previous: string | undefined, current: string) {
  return (
    previous === undefined || new Date(previous).toDateString() !== new Date(current).toDateString()
  );
}
export function resolveTurnCitations(input: {
  readonly message: SilanConversationMessage;
  readonly run: SilanRunSummary;
  readonly replyText: string;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly bots: ReadonlyArray<import("@t3tools/contracts/silan/bots").SilanBotRosterEntry>;
  readonly turnWorks?: ReadonlyArray<Pick<SilanWork, "botId">> | undefined;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly activeNoteReference: SilanObjectRef | null;
  readonly isLatest: boolean;
  readonly nextMessageCreatedAt?: string | undefined;
  readonly canPauseMemory: boolean;
  readonly retainedPausedEntityKeys?: ReadonlySet<string> | undefined;
}): ReadonlyArray<SilanCitationEntity> {
  const entities: SilanCitationEntity[] = [];
  const seen = new Set<string>();
  const combinedText = `${input.message.content}\n${input.replyText}`;

  const addNote = (
    objectId: SilanWorkObjectId,
    noteReason: NonNullable<Extract<SilanCitationEntity, { kind: "note" }>["noteReason"]>,
    canClear: boolean,
  ) => {
    const key = `note:${objectId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const page = input.notes.find((item) => item.id === objectId);
    entities.push({
      kind: "note",
      key,
      objectId,
      label: page?.title?.trim() ?? "",
      noteReason,
      ...(page ? { dateLabel: formatShortSilanMonthDay(page.updatedAt) } : {}),
      canClearFromTurn: canClear,
    });
  };

  const pinnedNoteRef = input.message.clientMetadata?.noteReference;
  if (pinnedNoteRef) {
    addNote(
      pinnedNoteRef.objectId,
      pinnedNoteRef.blockIds?.length ? "pinnedBlocks" : "pinnedNote",
      input.isLatest && input.activeNoteReference?.objectId === pinnedNoteRef.objectId,
    );
  }

  for (const entry of input.run.activity ?? []) {
    if (entry.kind === "note") {
      addNote(entry.objectId, entry.tool === "createNote" ? "createdNote" : "updatedNote", false);
    } else if (entry.kind === "bot") {
      const key = `bot:${entry.botId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const bot = input.bots.find((item) => item.id === entry.botId);
      entities.push({
        kind: "bot",
        key,
        botId: entry.botId,
        label: bot?.name ?? entry.name,
        summary: bot?.summary,
        botReason: "draftedBot",
        avatar: {
          seed: bot?.avatar.seed,
          title: bot?.name ?? entry.name,
          summary: bot?.summary ?? entry.name,
          runnerInstanceId: bot ? silanBotRunnerInstanceId(bot.defaultRunner) : undefined,
        },
      });
    }
  }

  for (const work of input.turnWorks ?? []) {
    if (!work.botId) continue;
    const key = `bot:${work.botId}`;
    if (seen.has(key)) continue;
    const bot = input.bots.find((item) => item.id === work.botId);
    if (!bot) continue;
    seen.add(key);
    entities.push({
      kind: "bot",
      key,
      botId: bot.id,
      label: bot.name,
      summary: bot.summary,
      botReason: "delegatedBot",
      avatar: {
        seed: bot.avatar.seed,
        title: bot.name,
        summary: bot.summary,
        runnerInstanceId: silanBotRunnerInstanceId(bot.defaultRunner),
      },
    });
  }

  // Match explicit `《Note Title》` or `@NoteTitle` references against live notes.
  for (const page of input.notes) {
    const cleanTitle = page.title.trim();
    if (!cleanTitle) continue;
    if (combinedText.includes(`《${cleanTitle}》`) || combinedText.includes(`@${cleanTitle}`)) {
      addNote(
        page.id,
        "referencedNote",
        input.isLatest && input.activeNoteReference?.objectId === page.id,
      );
    }
  }

  // Match `@BotName` mentions against live Bots.
  for (const bot of input.bots) {
    if (!combinedText.includes(`@${bot.name}`)) continue;
    const key = `bot:${bot.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entities.push({
      kind: "bot",
      key,
      botId: bot.id,
      label: bot.name,
      summary: bot.summary,
      botReason: "mentionedBot",
      avatar: {
        seed: bot.avatar.seed,
        title: bot.name,
        summary: bot.summary,
        runnerInstanceId: silanBotRunnerInstanceId(bot.defaultRunner),
      },
    });
  }

  // Server-recorded memory & note accesses replace guessed text matching;
  // legacy runs without `memoryUses` degrade gracefully without fabricating citations.
  const memoryUses = input.run.memoryUses;
  if (memoryUses !== undefined && memoryUses.length > 0) {
    const memoriesById = new Map(input.memories.map((memory) => [memory.id, memory] as const));
    const orderedUses = memoryUses.toSorted(
      (left, right) => memoryUseCitationPriority(left) - memoryUseCitationPriority(right),
    );
    for (const use of orderedUses) {
      if (use.noteObjectId !== undefined && use.memoryId === undefined) {
        if (!isHighSignalMemoryUse(use)) continue;
        addNote(
          use.noteObjectId,
          "referencedNote",
          input.isLatest && input.activeNoteReference?.objectId === use.noteObjectId,
        );
        continue;
      }
      if (use.memoryId === undefined) continue;
      // Injected L0/L1 entries were only in context, not used; showing them would cite every pinned item.
      if (!isHighSignalMemoryUse(use) && use.accessKind !== "searched") continue;
      const key = `memory:${use.memoryId}`;
      if (seen.has(key)) continue;
      const liveMemory = memoriesById.get(use.memoryId);
      if (liveMemory) {
        const retainedPaused =
          liveMemory.status === "paused" && input.retainedPausedEntityKeys?.has(key) === true;
        if (liveMemory.status !== "active" && !retainedPaused) continue;
      }
      const dateLabel = formatShortSilanMonthDay(
        liveMemory?.createdAt ?? use.createdAt ?? input.message.createdAt,
      );
      const labelSource = use.summary ?? liveMemory?.body ?? use.quote ?? "";
      const quote = use.quote ?? liveMemory?.body ?? use.summary ?? "";
      if (!labelSource && !quote) continue;
      seen.add(key);
      const fromConversationId = liveMemory?.conversationId ?? use.sourceConversationId ?? null;
      const fromTopicTitle = fromConversationId
        ? input.conversationTitles.get(fromConversationId)
        : undefined;
      const spaceId =
        use.sourceSpaceId ?? (liveMemory ? resolveMemoryEntrySpaceId(liveMemory) : null);
      const spaceTitle =
        use.sourceSpaceTitle ?? (spaceId ? input.spacesById.get(spaceId)?.title : undefined);
      const spaceScope: SilanCitationSpaceScope =
        spaceId !== null && spaceTitle
          ? { kind: "space", spaceId, title: spaceTitle }
          : { kind: "global" };
      const origin: "userStated" | "silanInferred" =
        (liveMemory?.origin ?? use.origin) === "userStated" ? "userStated" : "silanInferred";
      entities.push({
        kind: "memory",
        key,
        memoryId: use.memoryId,
        revision: liveMemory?.revision ?? use.memoryRevision ?? SilanRevision.make(1),
        label: shortenSilanMemoryLabel(labelSource || quote, dateLabel),
        origin,
        dateLabel,
        quote: quote || labelSource,
        ...(fromTopicTitle ? { fromTopicTitle } : {}),
        spaceScope,
        canPause: input.canPauseMemory && liveMemory !== undefined,
      });
    }
  }

  return entities;
}
