import {
  blockToProse,
  compileAssistantReply,
  hasOpenUiMarker,
  type SilanCompiledBlock,
} from "@silan/stream/headless";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type {
  SilanMemoryEntry,
  SilanMemoryEntryChange,
  SilanMemoryScope,
} from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import {
  decodeSilanStreamBlock,
  type SilanArtifactCardBlock,
  type SilanCompareTableBlock,
  type SilanInlineActionRowBlock,
  type SilanStreamBlock,
  type SilanStreamBlockKind,
} from "@t3tools/contracts/silan/streamBlocks";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as Option from "effect/Option";

/** Reserved height per card so a streaming placeholder and the finished card occupy the same row. */
const SILAN_OPENUI_MIN_HEIGHT: Readonly<Record<SilanStreamBlockKind, number>> = {
  PromptCard: 132,
  CompareTable: 148,
  InlineActionRow: 42,
  ArtifactCard: 54,
  ReentryBriefCard: 112,
};
const PENDING_FALLBACK_MIN_HEIGHT = 54;

/** Shared React key: the placeholder and the card it becomes reuse one slot. */
export const SILAN_OPENUI_CARD_SLOT_KEY = "openui-card";

export type SilanReplyPart =
  | { readonly kind: "markdown"; readonly key: string; readonly text: string }
  | {
      readonly kind: "card";
      readonly key: string;
      readonly block: SilanStreamBlock;
      readonly compiled: SilanCompiledBlock;
      readonly minHeight: number;
    }
  | { readonly kind: "pending"; readonly key: string; readonly minHeight: number };

/**
 * Splits a reply into markdown and its one inline card. Returns null when the reply has no
 * OpenUI so the caller renders its markdown exactly as before.
 */
export function planSilanReplyParts(
  text: string,
  streaming: boolean,
): ReadonlyArray<SilanReplyPart> | null {
  if (!hasOpenUiMarker(text, streaming)) return null;
  const compiled = compileAssistantReply(text, { streaming });
  const parts: SilanReplyPart[] = [];
  const pushMarkdown = (markdown: string) => {
    if (markdown.trim().length === 0) return;
    const previous = parts.at(-1);
    if (previous?.kind === "markdown") {
      parts[parts.length - 1] = { ...previous, text: `${previous.text}\n\n${markdown}` };
    } else {
      parts.push({ kind: "markdown", key: `md-${parts.length}`, text: markdown });
    }
  };
  for (const segment of compiled.segments) {
    if (segment.kind === "prose") {
      pushMarkdown(segment.text);
    } else if (segment.kind === "pending") {
      parts.push({
        kind: "pending",
        key: SILAN_OPENUI_CARD_SLOT_KEY,
        minHeight: segment.kindHint
          ? SILAN_OPENUI_MIN_HEIGHT[segment.kindHint]
          : PENDING_FALLBACK_MIN_HEIGHT,
      });
    } else {
      const decoded = decodeSilanStreamBlock({ kind: segment.block.kind, ...segment.block.props });
      if (Option.isSome(decoded)) {
        parts.push({
          kind: "card",
          key: SILAN_OPENUI_CARD_SLOT_KEY,
          block: decoded.value,
          compiled: segment.block,
          minHeight: SILAN_OPENUI_MIN_HEIGHT[decoded.value.kind],
        });
      } else {
        pushMarkdown(blockToProse(segment.block));
      }
    }
  }
  return parts;
}

export function choiceLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function memoryScope(
  conversationId: SilanConversationId,
  spaceId: SilanSpaceId | null,
): SilanMemoryScope {
  return spaceId ? { kind: "space", spaceId } : { kind: "conversation", conversationId };
}

/** D6: picking a column records its preference in the current Space (or this conversation). */
export function planComparePickMemory(input: {
  readonly block: SilanCompareTableBlock;
  readonly optionId: string;
  readonly conversationId: SilanConversationId;
  readonly spaceId: SilanSpaceId | null;
  readonly canMutateMemory: boolean;
}): SilanMemoryEntryChange | null {
  const option = input.block.options.find((candidate) => candidate.id === input.optionId);
  if (!input.canMutateMemory || !option?.preferenceSummary) return null;
  return {
    action: "record",
    scope: memoryScope(input.conversationId, input.spaceId),
    kind: "preference",
    body: option.preferenceSummary,
  };
}

const normalizeBody = (body: string) => body.trim().replace(/\s+/gu, " ").toLowerCase();

function findMatchingMemory(
  memories: ReadonlyArray<SilanMemoryEntry>,
  body: string,
): SilanMemoryEntry | undefined {
  const target = normalizeBody(body);
  return memories.find(
    (entry) =>
      (entry.status === "active" || entry.status === "paused") &&
      normalizeBody(entry.body) === target,
  );
}

export function inlineRowBody(block: SilanInlineActionRowBlock): string {
  return block.payload ?? block.label;
}

/** Whether a rule row starts switched on: an existing memory wins over the model's default. */
export function inlineRowInitialChecked(
  block: SilanInlineActionRowBlock,
  memories: ReadonlyArray<SilanMemoryEntry>,
): boolean {
  const existing = findMatchingMemory(memories, inlineRowBody(block));
  if (existing) return existing.status === "active";
  return block.defaultChecked === true;
}

/** The memory change a saveMemory or toggleRule row makes; null when memory already matches. */
export function planInlineRowMemory(input: {
  readonly block: SilanInlineActionRowBlock;
  readonly checked: boolean;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly conversationId: SilanConversationId;
  readonly spaceId: SilanSpaceId | null;
}): SilanMemoryEntryChange | null {
  const body = inlineRowBody(input.block);
  const existing = findMatchingMemory(input.memories, body);
  if (existing) {
    if (input.checked && existing.status === "paused") {
      return { action: "resume", memoryId: existing.id, expectedRevision: existing.revision };
    }
    if (!input.checked && existing.status === "active") {
      return { action: "pause", memoryId: existing.id, expectedRevision: existing.revision };
    }
    return null;
  }
  if (!input.checked) return null;
  return {
    action: "record",
    scope: memoryScope(input.conversationId, input.spaceId),
    kind: input.block.actionKind === "toggleRule" ? "workingRule" : "preference",
    body,
  };
}

export type SilanArtifactTarget =
  | { readonly kind: "note"; readonly note: SilanNotePage }
  | { readonly kind: "work"; readonly work: SilanWork }
  | { readonly kind: "noteByTitle"; readonly title: string };

const sameTitle = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

function workTouchesPath(work: SilanWork, path: string): boolean {
  const result = work.delegation?.result;
  if (!result) return false;
  const matches = (candidate: string) => candidate === path || candidate.endsWith(`/${path}`);
  return (
    result.files.some((file) => matches(file.path)) ||
    (result.gitHandoff?.changedEntries ?? []).some((entry) => matches(entry.path))
  );
}

/** Where an ArtifactCard opens: its file's Work, its note, or the note panel searching its title. */
export function resolveArtifactTarget(
  block: SilanArtifactCardBlock,
  notes: ReadonlyArray<SilanNotePage>,
  works: ReadonlyArray<SilanWork>,
): SilanArtifactTarget | null {
  if (block.filePath) {
    const work = works.find((candidate) => workTouchesPath(candidate, block.filePath!));
    if (work) return { kind: "work", work };
  }
  const title = block.noteTitle ?? (block.filePath ? undefined : block.title);
  if (!title) return null;
  const note = notes.find((candidate) => sameTitle(candidate.title, title));
  return note ? { kind: "note", note } : { kind: "noteByTitle", title };
}
