import {
  silanBotRunnerInstanceId,
  type SilanBotGroup,
  type SilanBotGroupId,
  type SilanBotId,
  type SilanBotRosterEntry,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanMemoryId,
  SilanMessageId,
  SilanNoteBlockId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import type {
  SilanWorkspaceSearchMemoryHit,
  SilanWorkspaceSearchMessageHit,
  SilanWorkspaceSearchSpaceHit,
} from "@t3tools/contracts/silan/workspaceSearch";

import type { SettingsPath } from "../../components/settings/settingsSearch";
import { matchBotTemplatesByQuery } from "../bots/botTemplates.logic";

export const SILAN_PALETTE_SCOPES = [
  "all",
  "spaces",
  "topics",
  "notes",
  "memories",
  "bots",
  "settings",
] as const;

export type SilanPaletteScope = (typeof SILAN_PALETTE_SCOPES)[number];

export function cycleSilanPaletteScope(
  current: SilanPaletteScope,
  reverse = false,
): SilanPaletteScope {
  const index = SILAN_PALETTE_SCOPES.indexOf(current);
  const delta = reverse ? -1 : 1;
  const nextIndex = (index + delta + SILAN_PALETTE_SCOPES.length) % SILAN_PALETTE_SCOPES.length;
  return SILAN_PALETTE_SCOPES[nextIndex] ?? "all";
}

export interface SearchHighlightSegment {
  readonly offset: number;
  readonly text: string;
  readonly matched: boolean;
}

export function splitSearchHighlightSegments(
  text: string,
  rawQuery: string,
): ReadonlyArray<SearchHighlightSegment> {
  const query = rawQuery.trim();
  if (!query || !text) {
    return [{ offset: 0, text, matched: false }];
  }
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);
  if (idx < 0) {
    return [{ offset: 0, text, matched: false }];
  }
  const segments: SearchHighlightSegment[] = [];
  if (idx > 0) {
    segments.push({ offset: 0, text: text.slice(0, idx), matched: false });
  }
  segments.push({ offset: idx, text: text.slice(idx, idx + query.length), matched: true });
  if (idx + query.length < text.length) {
    segments.push({
      offset: idx + query.length,
      text: text.slice(idx + query.length),
      matched: false,
    });
  }
  return segments;
}

export function sanitizeSilanPaletteLabel(label: string): string {
  return label
    .replace(/项目/gu, "空间")
    .replace(/目录/gu, "位置")
    .replace(/\bProjects\b/gu, "Spaces")
    .replace(/\bProject\b/gu, "Space")
    .replace(/\bDirectories\b/gu, "Locations")
    .replace(/\bDirectory\b/gu, "Location")
    .replace(/\bFolders\b/gu, "Locations")
    .replace(/\bFolder\b/gu, "Location");
}

/** A full-text note hit from either `silan.searchWorkspace` or the legacy note page finder. */
export interface SilanPaletteNoteHit {
  readonly objectId: SilanWorkObjectId;
  readonly title: string;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly match?: { readonly blockId: SilanNoteBlockId; readonly snippet: string } | undefined;
}

export interface SilanPaletteSettingsCandidate {
  readonly id: string;
  readonly to: SettingsPath;
  readonly targetId?: string | undefined;
  readonly sectionTitle: string;
  readonly itemTitle: string;
  readonly searchTerms?: ReadonlyArray<string> | undefined;
}

export type SilanPaletteRow =
  | {
      readonly kind: "create-space";
      readonly key: string;
      readonly prefillTitle: string | null;
    }
  | {
      readonly kind: "enter-move-space";
      readonly key: string;
      readonly disabled: boolean;
    }
  | {
      readonly kind: "space";
      readonly key: string;
      readonly spaceId: SilanSpaceId;
      readonly title: string;
      readonly topicCount: number;
      readonly noteCount: number;
      readonly waitingCount: number;
      readonly latestConversationId: SilanConversationId | null;
    }
  | {
      readonly kind: "topic";
      readonly key: string;
      readonly conversationId: SilanConversationId;
      readonly title: string;
      readonly spaceId: SilanSpaceId | null;
      readonly spaceTitle: string | null;
    }
  | {
      readonly kind: "note";
      readonly key: string;
      readonly noteId: SilanWorkObjectId;
      readonly title: string;
      readonly noteKind?: "document" | "database" | undefined;
      readonly spaceId: SilanSpaceId | null;
      readonly spaceTitle: string | null;
      readonly blockId?: SilanNoteBlockId | undefined;
      readonly snippet?: string | undefined;
    }
  | {
      readonly kind: "message";
      readonly key: string;
      readonly conversationId: SilanConversationId;
      readonly messageId: SilanMessageId;
      readonly conversationTitle: string;
      readonly snippet: string;
      readonly spaceId: SilanSpaceId | null;
      readonly spaceTitle: string | null;
    }
  | {
      readonly kind: "memory";
      readonly key: string;
      readonly memoryId: SilanMemoryId;
      readonly summary: string;
      readonly body: string;
      readonly spaceId: SilanSpaceId | null;
      readonly spaceTitle: string | null;
      readonly snippet?: string | undefined;
      readonly duplicateCount?: number | undefined;
    }
  | {
      readonly kind: "create-bot";
      readonly key: string;
    }
  | {
      readonly kind: "draft-bot";
      readonly key: string;
    }
  | {
      readonly kind: "bot-template";
      readonly key: string;
      readonly templateId: string;
      readonly avatarSeed: string;
      readonly nameEn: string;
      readonly nameZh: string;
      readonly summaryEn: string;
      readonly summaryZh: string;
    }
  | {
      readonly kind: "bot";
      readonly key: string;
      readonly botId: SilanBotId;
      readonly name: string;
      readonly summary: string;
      readonly avatarSeed: string;
      readonly runnerInstanceId: string;
      readonly status: "idle" | "work" | "wait" | "err";
    }
  | {
      readonly kind: "group";
      readonly key: string;
      readonly groupId: SilanBotGroupId;
      readonly title: string;
      readonly goal: string | null;
      readonly memberCount: number;
    }
  | {
      readonly kind: "new-topic";
      readonly key: string;
    }
  | {
      readonly kind: "open-inbox";
      readonly key: string;
    }
  | {
      readonly kind: "open-her";
      readonly key: string;
    }
  | {
      readonly kind: "open-notes";
      readonly key: string;
    }
  | {
      readonly kind: "setting";
      readonly key: string;
      readonly to: SettingsPath;
      readonly targetId?: string | undefined;
      readonly label: string;
    }
  | {
      readonly kind: "send-feedback";
      readonly key: string;
    }
  | {
      readonly kind: "move-target-space";
      readonly key: string;
      readonly spaceId: SilanSpaceId;
      readonly title: string;
      readonly goal: string | null;
      readonly isCurrent: boolean;
    }
  | {
      readonly kind: "create-and-move-space";
      readonly key: string;
      readonly prefillTitle: string | null;
    };

export interface SilanPaletteGroup {
  readonly id:
    | "quick-actions"
    | "space-actions"
    | "bot-actions"
    | "bot-templates"
    | "spaces"
    | "topics-notes"
    | "messages"
    | "memories"
    | "bots-settings"
    | "existing-spaces"
    | "create-new";
  readonly rows: ReadonlyArray<SilanPaletteRow>;
}

function matchesQueryTerms(query: string, ...fields: Array<string | null | undefined>): boolean {
  if (!query) return true;
  return fields.some((field) => field && field.toLowerCase().includes(query));
}

export function buildSilanPaletteSearchGroups(input: {
  readonly scope: SilanPaletteScope;
  readonly rawQuery: string;
  readonly canMutateSpace: boolean;
  readonly hasMovableConversation: boolean;
  readonly hasEnvironment?: boolean | undefined;
  readonly canViewInbox?: boolean | undefined;
  readonly canViewMemory?: boolean | undefined;
  readonly canViewNotes?: boolean | undefined;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly conversations: ReadonlyArray<SilanConversation>;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly ftsNotes?: ReadonlyArray<SilanPaletteNoteHit> | undefined;
  readonly searchedMemories?: ReadonlyArray<SilanMemoryEntry> | undefined;
  readonly workspaceMemories?: ReadonlyArray<SilanWorkspaceSearchMemoryHit> | undefined;
  readonly workspaceMessages?: ReadonlyArray<SilanWorkspaceSearchMessageHit> | undefined;
  readonly workspaceSpaces?: ReadonlyArray<SilanWorkspaceSearchSpaceHit> | undefined;
  readonly memories?: ReadonlyArray<SilanMemoryEntry> | undefined;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly botGroups?: ReadonlyArray<SilanBotGroup> | undefined;
  readonly settings: ReadonlyArray<SilanPaletteSettingsCandidate>;
  readonly waitingBySpaceId?: ReadonlyMap<SilanSpaceId, number> | undefined;
}): ReadonlyArray<SilanPaletteGroup> {
  const trimmed = input.rawQuery.trim();
  const q = trimmed.toLowerCase();
  const hasEnvironment = input.hasEnvironment !== false;

  const spaceTitleById = new Map<SilanSpaceId, string>();
  for (const space of input.spaces) {
    spaceTitleById.set(space.id, space.title);
  }

  const activeConversations = input.conversations.filter((conv) => conv.lifecycle === "active");
  const activeNotes = input.notes.filter((note) => note.lifecycle === "active");

  const topicCountBySpace = new Map<SilanSpaceId, number>();
  const latestConvBySpace = new Map<SilanSpaceId, SilanConversationId>();
  for (const conv of activeConversations) {
    if (!conv.spaceId) continue;
    topicCountBySpace.set(conv.spaceId, (topicCountBySpace.get(conv.spaceId) ?? 0) + 1);
    if (!latestConvBySpace.has(conv.spaceId)) {
      latestConvBySpace.set(conv.spaceId, conv.id);
    }
  }

  const noteCountBySpace = new Map<SilanSpaceId, number>();
  for (const note of activeNotes) {
    if (!note.spaceId) continue;
    noteCountBySpace.set(note.spaceId, (noteCountBySpace.get(note.spaceId) ?? 0) + 1);
  }

  const groups: SilanPaletteGroup[] = [];

  if (
    hasEnvironment &&
    (input.scope === "all" || input.scope === "topics" || input.scope === "notes")
  ) {
    const quickActionRows: SilanPaletteRow[] = [];
    if (input.scope === "all" || input.scope === "topics") {
      const newTopicMatches =
        !q ||
        matchesQueryTerms(
          q,
          "new topic",
          "new conversation",
          "new chat",
          "start topic",
          "新话题",
          "新建话题",
          "新对话",
        );
      if (newTopicMatches) {
        quickActionRows.push({ kind: "new-topic", key: "act:new-topic" });
      }
    }
    if (input.scope === "all") {
      if (
        input.canViewInbox !== false &&
        (!q ||
          matchesQueryTerms(
            q,
            "inbox",
            "needs you",
            "approval",
            "approvals",
            "pending",
            "收件箱",
            "需要你",
            "审批",
            "待办",
            "待确认",
          ))
      ) {
        quickActionRows.push({ kind: "open-inbox", key: "act:open-inbox" });
      }
      if (
        input.canViewMemory !== false &&
        (!q ||
          matchesQueryTerms(
            q,
            "her",
            "remembers",
            "memory",
            "memories",
            "she remembers",
            "她记得",
            "记忆",
          ))
      ) {
        quickActionRows.push({ kind: "open-her", key: "act:open-her" });
      }
    }
    if (
      (input.scope === "all" || input.scope === "notes") &&
      input.canViewNotes !== false &&
      (!q ||
        matchesQueryTerms(
          q,
          "notes",
          "note",
          "all notes",
          "databases",
          "笔记",
          "全部笔记",
          "文档",
          "数据表",
        ))
    ) {
      quickActionRows.push({ kind: "open-notes", key: "act:open-notes" });
    }
    if (quickActionRows.length > 0) {
      groups.push({ id: "quick-actions", rows: quickActionRows });
    }
  }

  if (
    hasEnvironment &&
    input.canMutateSpace &&
    (input.scope === "all" || input.scope === "spaces")
  ) {
    const actionRows: SilanPaletteRow[] = [
      {
        kind: "create-space",
        key: "act:create-space",
        prefillTitle: trimmed.length > 0 ? trimmed : null,
      },
    ];
    if (input.hasMovableConversation) {
      actionRows.push({
        kind: "enter-move-space",
        key: "act:move-space",
        disabled: false,
      });
    }
    groups.push({ id: "space-actions", rows: actionRows });
  }

  const botActionMatchesQuery =
    !q ||
    matchesQueryTerms(
      q,
      "new bot",
      "create bot",
      "draft bot",
      "bot",
      "template",
      "ask silan",
      "新建 bot",
      "创建 bot",
      "起草 bot",
      "模板",
      "让 silan 生成",
    );

  if (
    hasEnvironment &&
    (input.scope === "bots" || (input.scope === "all" && q.length > 0 && botActionMatchesQuery))
  ) {
    groups.push({
      id: "bot-actions",
      rows: [
        { kind: "create-bot", key: "act:create-bot" },
        { kind: "draft-bot", key: "act:draft-bot" },
      ],
    });
  } else if (hasEnvironment && input.scope === "all" && q.length === 0) {
    groups.push({
      id: "bot-actions",
      rows: [{ kind: "create-bot", key: "act:create-bot" }],
    });
  }

  if (hasEnvironment && (input.scope === "bots" || input.scope === "all")) {
    const matchedTemplates = matchBotTemplatesByQuery(q);
    const shouldShowTemplates = input.scope === "bots" || q.length > 0;
    if (shouldShowTemplates && matchedTemplates.length > 0) {
      const templateCap = input.scope === "bots" ? 10 : 3;
      groups.push({
        id: "bot-templates",
        rows: matchedTemplates.slice(0, templateCap).map((tpl) => ({
          kind: "bot-template" as const,
          key: `bot-template:${tpl.id}`,
          templateId: tpl.id,
          avatarSeed: tpl.avatarPresetId,
          nameEn: tpl.name.en,
          nameZh: tpl.name.zh,
          summaryEn: tpl.summary.en,
          summaryZh: tpl.summary.zh,
        })),
      });
    }
  }

  if (input.scope === "all" || input.scope === "spaces") {
    const localSpaceIds = new Set(input.spaces.map((space) => space.id));
    const matchedSpaces: ReadonlyArray<{
      readonly id: SilanSpaceId;
      readonly title: string;
      readonly originConversationId: SilanConversationId | null;
    }> = [
      ...input.spaces
        .filter((space) => matchesQueryTerms(q, space.title, space.goal, space.nextStep))
        .map((space) => ({
          id: space.id,
          title: space.title,
          originConversationId: space.originConversationId ?? null,
        })),
      ...(q
        ? (input.workspaceSpaces ?? [])
            .filter((hit) => !localSpaceIds.has(hit.spaceId))
            .map((hit) => ({ id: hit.spaceId, title: hit.title, originConversationId: null }))
        : []),
    ];
    const spaceRows: SilanPaletteRow[] = matchedSpaces
      .slice(0, input.scope === "spaces" ? 20 : 6)
      .map((space) => ({
        kind: "space" as const,
        key: `space:${space.id}`,
        spaceId: space.id,
        title: space.title,
        topicCount: topicCountBySpace.get(space.id) ?? 0,
        noteCount: noteCountBySpace.get(space.id) ?? 0,
        waitingCount: input.waitingBySpaceId?.get(space.id) ?? 0,
        latestConversationId: latestConvBySpace.get(space.id) ?? space.originConversationId,
      }));
    if (spaceRows.length > 0) {
      groups.push({ id: "spaces", rows: spaceRows });
    }
  }

  if (input.scope === "all" || input.scope === "topics" || input.scope === "notes") {
    const topicNoteRows: SilanPaletteRow[] = [];
    if (input.scope === "all" || input.scope === "topics") {
      const topicCap = input.scope === "topics" ? 20 : q ? 1 : 2;
      const matchedConversations = activeConversations
        .map((conv) => {
          const spaceTitle = conv.spaceId ? (spaceTitleById.get(conv.spaceId) ?? null) : null;
          const directMatch = matchesQueryTerms(q, conv.title);
          const anyMatch = directMatch || matchesQueryTerms(q, spaceTitle);
          return { conv, spaceTitle, directMatch, anyMatch };
        })
        .filter((item) => item.anyMatch)
        .toSorted((a, b) => Number(b.directMatch) - Number(a.directMatch));

      for (const { conv, spaceTitle } of matchedConversations.slice(0, topicCap)) {
        topicNoteRows.push({
          kind: "topic",
          key: `topic:${conv.id}`,
          conversationId: conv.id,
          title: conv.title?.trim() || "",
          spaceId: conv.spaceId ?? null,
          spaceTitle,
        });
      }
    }
    if (input.scope === "all" || input.scope === "notes") {
      const noteCap = input.scope === "notes" ? 24 : q ? 5 : 2;
      const activeNotesById = new Map<SilanWorkObjectId, SilanNotePage>();
      for (const note of activeNotes) {
        activeNotesById.set(note.id, note);
      }

      const addedNoteIds = new Set<SilanWorkObjectId>();
      let addedNotes = 0;

      if (q && input.ftsNotes && input.ftsNotes.length > 0) {
        for (const ftsPage of input.ftsNotes) {
          if (addedNoteIds.has(ftsPage.objectId)) continue;
          addedNoteIds.add(ftsPage.objectId);
          const localNote = activeNotesById.get(ftsPage.objectId);
          const spaceId = localNote?.spaceId ?? ftsPage.spaceId ?? null;
          const spaceTitle = spaceId ? (spaceTitleById.get(spaceId) ?? null) : null;
          const noteKind = localNote?.fields?.kind;
          topicNoteRows.push({
            kind: "note",
            key: `note:${ftsPage.objectId}`,
            noteId: ftsPage.objectId,
            title: ftsPage.title.trim(),
            ...(noteKind === "database" || noteKind === "document" ? { noteKind } : {}),
            spaceId,
            spaceTitle,
            ...(ftsPage.match
              ? { blockId: ftsPage.match.blockId, snippet: ftsPage.match.snippet }
              : {}),
          });
          addedNotes += 1;
          if (addedNotes >= noteCap) break;
        }
      }

      if (addedNotes < noteCap) {
        const matchedNotes = activeNotes
          .filter((note) => !addedNoteIds.has(note.id))
          .map((note) => {
            const spaceTitle = note.spaceId ? (spaceTitleById.get(note.spaceId) ?? null) : null;
            const directMatch = matchesQueryTerms(q, note.title);
            const anyMatch = directMatch || matchesQueryTerms(q, spaceTitle);
            return { note, spaceTitle, directMatch, anyMatch };
          })
          .filter((item) => item.anyMatch)
          .toSorted((a, b) => Number(b.directMatch) - Number(a.directMatch));

        for (const { note, spaceTitle } of matchedNotes.slice(0, noteCap - addedNotes)) {
          addedNoteIds.add(note.id);
          const noteKind = note.fields?.kind;
          topicNoteRows.push({
            kind: "note",
            key: `note:${note.id}`,
            noteId: note.id,
            title: note.title.trim(),
            ...(noteKind === "database" || noteKind === "document" ? { noteKind } : {}),
            spaceId: note.spaceId ?? null,
            spaceTitle,
          });
        }
      }
    }
    if (topicNoteRows.length > 0) {
      groups.push({ id: "topics-notes", rows: topicNoteRows });
    }
  }

  if (q && (input.scope === "all" || input.scope === "topics")) {
    const messageCap = input.scope === "topics" ? 20 : 4;
    const messageRows: SilanPaletteRow[] = [];
    const seenMessageIds = new Set<SilanMessageId>();
    for (const hit of input.workspaceMessages ?? []) {
      if (seenMessageIds.has(hit.messageId)) continue;
      seenMessageIds.add(hit.messageId);
      messageRows.push({
        kind: "message",
        key: `message:${hit.messageId}`,
        conversationId: hit.conversationId,
        messageId: hit.messageId,
        conversationTitle: hit.conversationTitle?.trim() || "",
        snippet: hit.snippet,
        spaceId: hit.spaceId,
        spaceTitle: hit.spaceId ? (spaceTitleById.get(hit.spaceId) ?? null) : null,
      });
      if (messageRows.length >= messageCap) break;
    }
    if (messageRows.length > 0) {
      groups.push({ id: "messages", rows: messageRows });
    }
  }

  if (
    hasEnvironment &&
    input.canViewMemory !== false &&
    (input.scope === "memories" || (input.scope === "all" && q.length > 0))
  ) {
    const memoryCap = input.scope === "memories" ? 20 : 5;
    const memoryRows: SilanPaletteRow[] = [];
    const addedMemoryIds = new Set<SilanMemoryId>();

    const resolveEntrySpace = (entry: SilanMemoryEntry) => {
      const spaceId = resolveMemoryScopeSpaceId(entry.scope);
      const spaceTitle = spaceId ? (spaceTitleById.get(spaceId) ?? null) : null;
      return { spaceId, spaceTitle };
    };

    const pushMemoryRow = (
      entry: SilanMemoryEntry,
      spaceId: SilanSpaceId | null,
      spaceTitle: string | null,
    ) => {
      addedMemoryIds.add(entry.id);
      const primaryText = entry.summary || entry.body;
      const snippet =
        q.length > 0 && !matchesQueryTerms(q, primaryText)
          ? entry.body && entry.body !== primaryText && matchesQueryTerms(q, entry.body)
            ? entry.body
            : entry.evidenceQuote && matchesQueryTerms(q, entry.evidenceQuote)
              ? entry.evidenceQuote
              : undefined
          : undefined;
      memoryRows.push({
        kind: "memory",
        key: `memory:${entry.id}`,
        memoryId: entry.id,
        summary: entry.summary,
        body: entry.body,
        spaceId,
        spaceTitle,
        ...(snippet !== undefined ? { snippet } : {}),
      });
    };

    if (q.length > 0) {
      for (const hit of input.workspaceMemories ?? []) {
        if (addedMemoryIds.has(hit.memoryId)) continue;
        addedMemoryIds.add(hit.memoryId);
        const spaceId = resolveMemoryScopeSpaceId(hit.scope);
        const primaryText = hit.summary || hit.body;
        memoryRows.push({
          kind: "memory",
          key: `memory:${hit.memoryId}`,
          memoryId: hit.memoryId,
          summary: hit.summary,
          body: hit.body,
          spaceId,
          spaceTitle: spaceId ? (spaceTitleById.get(spaceId) ?? null) : null,
          ...(hit.body !== primaryText && !matchesQueryTerms(q, primaryText)
            ? { snippet: hit.body }
            : {}),
          ...(hit.duplicateCount > 1 ? { duplicateCount: hit.duplicateCount } : {}),
        });
        if (memoryRows.length >= memoryCap) break;
      }
    }

    if (
      memoryRows.length < memoryCap &&
      q.length > 0 &&
      input.searchedMemories &&
      input.searchedMemories.length > 0
    ) {
      for (const entry of input.searchedMemories) {
        if (entry.status !== "active" && entry.status !== "candidate") continue;
        if (addedMemoryIds.has(entry.id)) continue;
        const { spaceId, spaceTitle } = resolveEntrySpace(entry);
        pushMemoryRow(entry, spaceId, spaceTitle);
        if (memoryRows.length >= memoryCap) break;
      }
    }

    if (memoryRows.length < memoryCap) {
      const localCandidates = (input.memories ?? [])
        .filter(
          (entry) =>
            (entry.status === "active" || entry.status === "candidate") &&
            !addedMemoryIds.has(entry.id),
        )
        .map((entry) => {
          const { spaceId, spaceTitle } = resolveEntrySpace(entry);
          const directMatch = matchesQueryTerms(
            q,
            entry.summary,
            entry.body,
            entry.evidenceQuote,
            entry.ruleKey,
            entry.ruleValue,
          );
          const anyMatch = directMatch || matchesQueryTerms(q, spaceTitle);
          return { entry, spaceId, spaceTitle, directMatch, anyMatch };
        })
        .filter((item) => item.anyMatch)
        .toSorted((a, b) => Number(b.directMatch) - Number(a.directMatch));

      for (const { entry, spaceId, spaceTitle } of localCandidates.slice(
        0,
        memoryCap - memoryRows.length,
      )) {
        pushMemoryRow(entry, spaceId, spaceTitle);
      }
    }

    if (memoryRows.length > 0) {
      groups.push({ id: "memories", rows: memoryRows });
    }
  }

  if (input.scope === "all" || input.scope === "bots" || input.scope === "settings") {
    const botSettingRows: SilanPaletteRow[] = [];
    if (hasEnvironment && (input.scope === "all" || input.scope === "bots")) {
      let addedBots = 0;
      const botCap = input.scope === "bots" ? 20 : 3;
      for (const bot of input.bots) {
        if (bot.lifecycle !== "active") continue;
        if (!matchesQueryTerms(q, bot.name, bot.summary, bot.activity.headline)) continue;
        const status: "idle" | "work" | "wait" | "err" =
          bot.activity.state === "needsYou"
            ? "wait"
            : bot.activity.state === "working" || bot.activity.state === "thinking"
              ? "work"
              : bot.activity.state === "failed"
                ? "err"
                : "idle";
        const runnerInstanceId = silanBotRunnerInstanceId(bot.defaultRunner);
        botSettingRows.push({
          kind: "bot",
          key: `bot:${bot.id}`,
          botId: bot.id,
          name: bot.name,
          summary: bot.summary,
          avatarSeed: bot.avatar.seed,
          runnerInstanceId: runnerInstanceId ?? "silanModel",
          status,
        });
        addedBots += 1;
        if (addedBots >= botCap) break;
      }

      let addedGroups = 0;
      const groupCap = input.scope === "bots" ? 20 : 3;
      for (const group of input.botGroups ?? []) {
        if (group.lifecycle !== "active") continue;
        if (!matchesQueryTerms(q, group.title, group.goal)) continue;
        botSettingRows.push({
          kind: "group",
          key: `group:${group.id}`,
          groupId: group.id,
          title: group.title,
          goal: group.goal,
          memberCount: group.members.length,
        });
        addedGroups += 1;
        if (addedGroups >= groupCap) break;
      }
    }

    if (input.scope === "all" || input.scope === "settings") {
      const feedbackMatchesQuery =
        !q ||
        matchesQueryTerms(
          q,
          "send feedback",
          "feedback",
          "report bug",
          "bug",
          "suggestion",
          "issue",
          "反馈",
          "发送反馈",
          "意见",
          "建议",
          "问题",
        );
      if (feedbackMatchesQuery && (input.scope === "settings" || q.length > 0)) {
        botSettingRows.push({
          kind: "send-feedback",
          key: "act:send-feedback",
        });
      }

      const seenPaths = new Set<string>();
      const settingCap = input.scope === "settings" ? 16 : 3;
      for (const candidate of input.settings) {
        const sectionClean = sanitizeSilanPaletteLabel(candidate.sectionTitle);
        const itemClean = sanitizeSilanPaletteLabel(candidate.itemTitle);
        const matches = matchesQueryTerms(
          q,
          sectionClean,
          itemClean,
          ...(candidate.searchTerms ?? []),
        );
        if (!matches) continue;
        const dedupeKey = q ? candidate.id : candidate.to;
        if (seenPaths.has(dedupeKey)) continue;
        seenPaths.add(dedupeKey);
        const label =
          q && itemClean && itemClean !== sectionClean
            ? `${sectionClean} · ${itemClean}`
            : sectionClean;
        botSettingRows.push({
          kind: "setting",
          key: `setting:${candidate.id}`,
          to: candidate.to,
          ...(candidate.targetId ? { targetId: candidate.targetId } : {}),
          label,
        });
        if (seenPaths.size >= settingCap) break;
      }
    }

    if (botSettingRows.length > 0) {
      groups.push({ id: "bots-settings", rows: botSettingRows });
    }
  }

  return rankSilanPaletteGroups(groups, q);
}

const SILAN_PALETTE_HIT_GROUP_IDS: ReadonlySet<SilanPaletteGroup["id"]> = new Set([
  "spaces",
  "topics-notes",
  "messages",
  "memories",
  "bot-templates",
  "bots-settings",
]);

/**
 * With a typed query and at least one real match, the "name a new space after the query"
 * fallback must sit below the matches instead of stealing the first Enter.
 */
export function rankSilanPaletteGroups(
  groups: ReadonlyArray<SilanPaletteGroup>,
  query: string,
): ReadonlyArray<SilanPaletteGroup> {
  if (!query.trim()) return groups;
  const hasRealHits = groups.some((group) => SILAN_PALETTE_HIT_GROUP_IDS.has(group.id));
  if (!hasRealHits) return groups;
  const fallbacks = groups.filter((group) => group.id === "space-actions");
  if (fallbacks.length === 0) return groups;
  return [...groups.filter((group) => group.id !== "space-actions"), ...fallbacks];
}

function resolveMemoryScopeSpaceId(scope: SilanMemoryEntry["scope"]): SilanSpaceId | null {
  switch (scope.kind) {
    case "space":
    case "botInSpace":
      return scope.spaceId;
    case "conversation":
      return scope.spaceId ?? null;
    case "global":
    case "bot":
      return null;
  }
}

export function buildSilanPaletteMoveGroups(input: {
  readonly rawQuery: string;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly currentSpaceId: SilanSpaceId | null;
}): ReadonlyArray<SilanPaletteGroup> {
  const trimmed = input.rawQuery.trim();
  const q = trimmed.toLowerCase();

  const existingRows: SilanPaletteRow[] = input.spaces
    .filter((space) => matchesQueryTerms(q, space.title, space.goal))
    .map((space) => ({
      kind: "move-target-space" as const,
      key: `move-space:${space.id}`,
      spaceId: space.id,
      title: space.title,
      goal: space.goal && space.goal !== space.title ? space.goal : null,
      isCurrent: space.id === input.currentSpaceId,
    }));

  const groups: SilanPaletteGroup[] = [];
  if (existingRows.length > 0) {
    groups.push({ id: "existing-spaces", rows: existingRows });
  }
  groups.push({
    id: "create-new",
    rows: [
      {
        kind: "create-and-move-space",
        key: "act:create-and-move",
        prefillTitle: trimmed.length > 0 ? trimmed : null,
      },
    ],
  });
  return groups;
}
