import { hasSilanErrorTag } from "@t3tools/client-runtime/state/silan";
import {
  isSilanRunRetryable,
  type SilanRunActivity,
  type SilanRunBudget,
  type SilanRunFailure,
  type SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMessageId,
  SilanNoteBlockId,
  type SilanObjectRef,
  SilanRunId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { resolveSilanRunFailureKind } from "../../silan/chat/stream/silanErrorText.logic";
import { silanHomeSearch } from "../../silan/shell/silanSearch";

const environmentIdFromSearch = Schema.decodeUnknownOption(EnvironmentId);
const conversationIdFromSearch = Schema.decodeUnknownOption(SilanConversationId);
const spaceIdFromSearch = Schema.decodeUnknownOption(SilanSpaceId);
const notePageIdFromSearch = Schema.decodeUnknownOption(SilanWorkObjectId);
const noteBlockIdFromSearch = Schema.decodeUnknownOption(SilanNoteBlockId);
const messageIdFromSearch = Schema.decodeUnknownOption(SilanMessageId);
const runIdFromSearch = Schema.decodeUnknownOption(SilanRunId);

export interface SilanSearch {
  readonly environmentId?: EnvironmentId;
  readonly conversationId?: SilanConversationId;
  readonly spaceId?: SilanSpaceId;
  readonly focusMessageId?: SilanMessageId;
  readonly focusRunId?: SilanRunId;
}

export function validateSilanSearch(search: Record<string, unknown>): SilanSearch {
  const environmentId = Option.getOrUndefined(environmentIdFromSearch(search.environmentId));
  const conversationId = Option.getOrUndefined(conversationIdFromSearch(search.conversationId));
  const spaceId = Option.getOrUndefined(spaceIdFromSearch(search.spaceId));
  const focusMessageId = Option.getOrUndefined(messageIdFromSearch(search.focusMessageId));
  const focusRunId = Option.getOrUndefined(runIdFromSearch(search.focusRunId));
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(focusMessageId === undefined ? {} : { focusMessageId }),
    ...(focusRunId === undefined ? {} : { focusRunId }),
  };
}

export interface SilanNotesSearch extends SilanSearch {
  readonly pageId?: SilanWorkObjectId;
  readonly blockId?: SilanNoteBlockId;
}

export function validateSilanNotesSearch(search: Record<string, unknown>): SilanNotesSearch {
  const pageId = Option.getOrUndefined(notePageIdFromSearch(search.pageId));
  const blockId = Option.getOrUndefined(noteBlockIdFromSearch(search.blockId));
  return {
    ...validateSilanSearch(search),
    ...(pageId === undefined ? {} : { pageId }),
    ...(blockId === undefined ? {} : { blockId }),
  };
}

export function isSilanEntryPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/silan" || pathname === "/silan/";
}

export function silanShortcutSearch(
  location: { readonly pathname: string; readonly search: Record<string, unknown> },
  action: "open" | "new",
): SilanSearch {
  if (!isSilanEntryPath(location.pathname)) return {};
  const search = validateSilanSearch(location.search);
  if (action === "open") return search;
  return search.environmentId === undefined ? {} : { environmentId: search.environmentId };
}

export type SilanCitationActionKind =
  | "draftedBot"
  | "delegatedBot"
  | "createdNote"
  | "updatedNote"
  | "checkedNote"
  | "used"
  | "mentionedBot";

const CITATION_ACTION_ORDER: ReadonlyArray<SilanCitationActionKind> = [
  "draftedBot",
  "delegatedBot",
  "createdNote",
  "updatedNote",
  "checkedNote",
  "used",
  "mentionedBot",
];

function classifySilanCitationAction<
  T extends {
    readonly kind: "memory" | "understanding" | "note" | "bot";
    readonly noteReason?:
      | "pinnedBlocks"
      | "pinnedNote"
      | "createdNote"
      | "updatedNote"
      | "referencedNote"
      | undefined;
    readonly botReason?: "draftedBot" | "delegatedBot" | "mentionedBot" | undefined;
  },
>(entity: T): SilanCitationActionKind {
  if (entity.kind === "bot") {
    if (entity.botReason === "delegatedBot") return "delegatedBot";
    if (entity.botReason === "mentionedBot") return "mentionedBot";
    return "draftedBot";
  }
  if (entity.kind === "note") {
    if (entity.noteReason === "createdNote") return "createdNote";
    if (entity.noteReason === "updatedNote") return "updatedNote";
    return "checkedNote";
  }
  return "used";
}

/**
 * Drops tool-step entities (notes and bots) that `SilanTurnTrace` already surfaces as clickable
 * pills, leaving passive citations (memories, understandings, and non-trace mentions) below.
 */
export function filterSilanTraceCoveredCitations<
  T extends {
    readonly kind: "memory" | "understanding" | "note" | "bot";
    readonly objectId?: string | undefined;
    readonly botId?: string | undefined;
    readonly noteReason?:
      | "pinnedBlocks"
      | "pinnedNote"
      | "createdNote"
      | "updatedNote"
      | "referencedNote"
      | undefined;
  },
>(
  entities: ReadonlyArray<T>,
  input: {
    readonly activity?: ReadonlyArray<SilanRunActivity> | undefined;
    readonly anchoredWorks?: ReadonlyArray<{ readonly botId?: string | undefined }> | undefined;
  },
): ReadonlyArray<T> {
  const activity = input.activity ?? [];
  if (activity.length === 0 || entities.length === 0) return entities;

  const traceNoteIds = new Set<string>();
  const traceBotIds = new Set<string>();
  let hasReadNoteTool = false;
  let hasWorkDispatch = false;

  for (const entry of activity) {
    if (entry.kind === "note") {
      traceNoteIds.add(entry.objectId);
    } else if (entry.kind === "bot") {
      traceBotIds.add(entry.botId);
    } else if (entry.kind === "subtask") {
      hasWorkDispatch = true;
    } else if (entry.kind === "tool" && entry.error === undefined) {
      if (entry.tool === "readNote") {
        hasReadNoteTool = true;
      } else if (
        entry.tool === "proposeWork" ||
        entry.tool === "startWork" ||
        entry.tool === "delegateSubtask"
      ) {
        hasWorkDispatch = true;
      }
    }
  }

  if (hasWorkDispatch) {
    const primaryWorkBotId = input.anchoredWorks?.[0]?.botId;
    if (primaryWorkBotId) {
      traceBotIds.add(primaryWorkBotId);
    }
  }

  return entities.filter((entity) => {
    if (entity.kind === "note") {
      if (entity.objectId && traceNoteIds.has(entity.objectId)) return false;
      if (hasReadNoteTool && entity.noteReason === "referencedNote") return false;
      return true;
    }
    if (entity.kind === "bot") {
      if (entity.botId && traceBotIds.has(entity.botId)) return false;
      return true;
    }
    return true;
  });
}

export function groupSilanTurnCitations<
  T extends {
    readonly kind: "memory" | "understanding" | "note" | "bot";
    readonly noteReason?:
      | "pinnedBlocks"
      | "pinnedNote"
      | "createdNote"
      | "updatedNote"
      | "referencedNote"
      | undefined;
    readonly botReason?: "draftedBot" | "delegatedBot" | "mentionedBot" | undefined;
  },
>(
  entities: ReadonlyArray<T>,
): ReadonlyArray<{ readonly kind: SilanCitationActionKind; readonly entities: ReadonlyArray<T> }> {
  if (entities.length === 0) return [];
  const buckets = new Map<SilanCitationActionKind, T[]>();
  for (const entity of entities) {
    const actionKind = classifySilanCitationAction(entity);
    const list = buckets.get(actionKind);
    if (list) {
      list.push(entity);
    } else {
      buckets.set(actionKind, [entity]);
    }
  }
  const groups: Array<{
    readonly kind: SilanCitationActionKind;
    readonly entities: ReadonlyArray<T>;
  }> = [];
  for (const kind of CITATION_ACTION_ORDER) {
    const list = buckets.get(kind);
    if (list && list.length > 0) {
      groups.push({ kind, entities: list });
    }
  }
  return groups;
}
/** While she replies the send key stops her, until there is something to send instead. */
export function silanComposerAction(input: {
  readonly replying: boolean;
  readonly pending: boolean;
  readonly text: string;
  readonly hasAttachments?: boolean;
}): "stop" | "send" {
  return input.replying && !input.pending && input.text.trim() === "" && !input.hasAttachments
    ? "stop"
    : "send";
}

/**
 * While a send RPC is in flight (`saving === true`), the draft still stores `pending` for reload
 * durability, but the UI renders the message optimistically in the timeline instead of flashing
 * the "awaiting confirmation" retry banner. That banner only appears after a failure or reload.
 */
export function resolveSilanPendingDisplay(input: {
  readonly hasPending: boolean;
  readonly saving: boolean;
}): {
  readonly showPendingBanner: boolean;
  readonly showOptimisticMessage: boolean;
} {
  return {
    showPendingBanner: input.hasPending && !input.saving,
    showOptimisticMessage: input.hasPending && input.saving,
  };
}

export type SilanRunFailureAction =
  | "retry"
  | "retryLater"
  | "continue"
  | "continueNewTurn"
  | "resend"
  | "settings"
  | "changeModel"
  | "raiseLimit";

export interface SilanRunFailureDescription {
  readonly kind: SilanRunFailure | "interrupted";
  readonly budgetLimit?: SilanRunBudget;
  readonly waitedSeconds?: number;
  readonly wallClockMinutes?: number;
  readonly actions: ReadonlyArray<SilanRunFailureAction>;
}

export function describeSilanRunFailure(
  run: Pick<SilanRunSummary, "status" | "failure" | "activity" | "usage">,
  options: {
    readonly isLatest: boolean;
    readonly busy: boolean;
    readonly modelConfigured: boolean;
    readonly canSubmit: boolean;
    /** This device reports no network; generic model failures then read as connection loss. */
    readonly offline?: boolean;
  },
): SilanRunFailureDescription | null {
  const canActOnTurn =
    options.isLatest && !options.busy && options.modelConfigured && options.canSubmit;
  if (run.status === "interrupted") {
    return {
      kind: "interrupted",
      actions: canActOnTurn ? ["continue"] : [],
    };
  }
  if (run.status !== "failed") return null;
  const kind: SilanRunFailure = resolveSilanRunFailureKind(run.failure ?? "modelFailed", {
    offline: options.offline === true,
  });
  const canRetry = canActOnTurn && isSilanRunRetryable(run as SilanRunSummary);
  const canContinueAfterMutations = canActOnTurn && !canRetry;
  const retryOrContinue = (
    retryAction: "retry" | "retryLater",
  ): ReadonlyArray<"retry" | "retryLater" | "continueNewTurn"> =>
    canRetry ? [retryAction] : canContinueAfterMutations ? ["continueNewTurn"] : [];
  switch (kind) {
    case "modelTimeout": {
      const waitedSeconds =
        run.usage?.durationMs !== undefined && run.usage.durationMs >= 1_000
          ? Math.max(1, Math.round(run.usage.durationMs / 1_000))
          : undefined;
      return {
        kind,
        ...(waitedSeconds === undefined ? {} : { waitedSeconds }),
        actions: [...retryOrContinue("retry"), "settings"],
      };
    }
    case "rateLimited":
      return {
        kind,
        actions: [...retryOrContinue("retryLater"), "settings"],
      };
    case "modelUnavailable":
      return {
        kind,
        actions: [...retryOrContinue("retry"), "changeModel"],
      };
    case "modelFailed":
      return {
        kind,
        actions: [...retryOrContinue("retry"), "settings"],
      };
    case "modelOverloaded":
    case "networkError":
      return {
        kind,
        actions: retryOrContinue("retry"),
      };
    case "modelAuthFailed":
      return {
        kind,
        actions: [...retryOrContinue("retry"), "settings"],
      };
    case "modelNotFound":
      return {
        kind,
        actions: [...retryOrContinue("retry"), "changeModel"],
      };
    case "invalidResponse":
      return {
        kind,
        actions: retryOrContinue("retry"),
      };
    case "budgetExceeded": {
      let budgetLimit: SilanRunBudget | undefined;
      for (const entry of run.activity ?? []) {
        if (entry.kind === "budget") budgetLimit = entry.limit;
      }
      const budgetMs = run.usage?.wallClockBudgetMs ?? run.usage?.durationMs;
      const wallClockMinutes =
        budgetLimit === "wallClock" && budgetMs !== undefined && budgetMs > 0
          ? Math.max(1, Math.round(budgetMs / 60_000))
          : undefined;
      return {
        kind,
        ...(budgetLimit === undefined ? {} : { budgetLimit }),
        ...(wallClockMinutes === undefined ? {} : { wallClockMinutes }),
        actions: [...(canActOnTurn ? (["continueNewTurn"] as const) : []), "raiseLimit"],
      };
    }
    case "accessChanged":
      return {
        kind,
        actions: canActOnTurn ? ["resend"] : [],
      };
    case "visionUnsupported":
      return {
        kind,
        actions: ["changeModel"],
      };
  }
}

export interface SilanComposerTrigger {
  readonly mode: "mention" | "slash";
  readonly query: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
}

/**
 * Detects an active `@query` mention token or leading `/query` slash command
 * at the caret inside the Silan composer textarea.
 */
export function detectSilanComposerTrigger(
  text: string,
  selectionStart: number,
): SilanComposerTrigger | null {
  const cursor = Math.max(0, Math.min(selectionStart, text.length));
  const before = text.slice(0, cursor);

  const slashMatch = /^\/([^\s/]*)$/u.exec(before);
  if (slashMatch) {
    return {
      mode: "slash",
      query: slashMatch[1] ?? "",
      replaceStart: 0,
      replaceEnd: cursor,
    };
  }

  const mentionMatch = /(?:^|[\s([{"'“‘《])@([^\s@]*)$/u.exec(before);
  if (mentionMatch) {
    const query = mentionMatch[1] ?? "";
    const replaceStart = cursor - query.length - 1;
    return {
      mode: "mention",
      query,
      replaceStart,
      replaceEnd: cursor,
    };
  }

  return null;
}

export function formatShortSilanMonthDay(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate.slice(0, 10);
  return `${parsed.getMonth() + 1}·${String(parsed.getDate()).padStart(2, "0")}`;
}

export function shortenSilanMemoryLabel(text: string, datePrefix?: string): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  const maxChars = 16;
  const glyphs = Array.from(clean);
  const body = glyphs.length > maxChars ? `${glyphs.slice(0, maxChars).join("")}…` : clean;
  return datePrefix ? `${datePrefix} ${body}` : body;
}

const SILAN_SCROLL_FOLLOW_BOTTOM_THRESHOLD_PX = 48;

export interface SilanScrollFollowInput {
  readonly currentlyFollowing: boolean;
  readonly scrollTop: number;
  readonly prevScrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly userInitiated: boolean;
}

export function nextSilanScrollFollowState(input: SilanScrollFollowInput): boolean {
  const distanceFromBottom = Math.max(0, input.scrollHeight - input.clientHeight - input.scrollTop);
  if (input.userInitiated && input.scrollTop < input.prevScrollTop - 1) {
    return false;
  }
  return distanceFromBottom <= SILAN_SCROLL_FOLLOW_BOTTOM_THRESHOLD_PX;
}

export type WriteReplyToNoteState = "idle" | "writing" | "written" | "failed";

export async function runWriteReplyToNote(input: {
  readonly currentState: WriteReplyToNoteState;
  readonly markdown: string;
  readonly write: (markdown: string) => Promise<boolean>;
  readonly setState: (next: WriteReplyToNoteState) => void;
}): Promise<boolean> {
  if (input.currentState === "writing" || input.currentState === "written") {
    return false;
  }
  input.setState("writing");
  try {
    const ok = await input.write(input.markdown);
    input.setState(ok ? "written" : "failed");
    return ok;
  } catch {
    input.setState("failed");
    return false;
  }
}

export function buildSilanConversationSelectNav(input: {
  readonly currentExplicitEnvironmentId: EnvironmentId | undefined;
  readonly targetEnvironmentId: EnvironmentId;
  readonly conversationId?: SilanConversationId | undefined;
  readonly focusMessageId?: SilanMessageId | undefined;
  readonly focusRunId?: SilanRunId | undefined;
  readonly replace?: boolean | undefined;
  readonly pinEnvironment?: boolean | undefined;
}): {
  readonly to: "/";
  readonly search: {
    readonly environmentId?: EnvironmentId;
    readonly conversationId?: SilanConversationId;
    readonly focusMessageId?: SilanMessageId;
    readonly focusRunId?: SilanRunId;
  };
  readonly replace: boolean;
  readonly rememberedExplicitEnvironmentId: EnvironmentId | undefined;
} {
  const explicitEnvironmentId =
    input.pinEnvironment || input.currentExplicitEnvironmentId !== undefined
      ? input.targetEnvironmentId
      : undefined;
  return {
    to: "/",
    search: silanHomeSearch({
      explicitEnvironmentId,
      conversationId: input.conversationId,
      focusMessageId: input.focusMessageId,
      focusRunId: input.focusRunId,
    }),
    replace: Boolean(input.replace),
    rememberedExplicitEnvironmentId: explicitEnvironmentId,
  };
}

export interface SilanComposerMentionItem {
  readonly key: string;
  readonly label: string;
  readonly token: string;
  readonly noteId?: SilanWorkObjectId;
}

function removeMentionTokenFromText(text: string, token: string): string {
  return text
    .replace(token, "")
    .replace(/\s{2,}/gu, " ")
    .trim();
}

function lastRemainingNoteRef(
  mentions: ReadonlyArray<SilanComposerMentionItem>,
): SilanObjectRef | null {
  for (let i = mentions.length - 1; i >= 0; i -= 1) {
    const noteId = mentions[i]?.noteId;
    if (noteId !== undefined) {
      return { kind: "note", objectId: noteId };
    }
  }
  return null;
}

export function reconcileComposerMentionsOnTextChange(input: {
  readonly nextText: string;
  readonly selectedMentions: ReadonlyArray<SilanComposerMentionItem>;
  readonly noteReference: SilanObjectRef | null;
}): {
  readonly nextMentions: ReadonlyArray<SilanComposerMentionItem>;
  readonly nextNoteReference: SilanObjectRef | null;
  readonly noteReferenceChanged: boolean;
} {
  const nextMentions: SilanComposerMentionItem[] = [];
  const removedNoteIds = new Set<SilanWorkObjectId>();
  for (const mention of input.selectedMentions) {
    if (input.nextText.includes(mention.token)) {
      nextMentions.push(mention);
    } else if (mention.noteId !== undefined) {
      removedNoteIds.add(mention.noteId);
    }
  }
  if (
    input.noteReference !== null &&
    !input.noteReference.blockIds?.length &&
    removedNoteIds.has(input.noteReference.objectId)
  ) {
    return {
      nextMentions,
      nextNoteReference: lastRemainingNoteRef(nextMentions),
      noteReferenceChanged: true,
    };
  }
  return {
    nextMentions,
    nextNoteReference: input.noteReference,
    noteReferenceChanged: false,
  };
}

export function removeComposerMention(input: {
  readonly text: string;
  readonly mention: SilanComposerMentionItem;
  readonly selectedMentions: ReadonlyArray<SilanComposerMentionItem>;
  readonly noteReference: SilanObjectRef | null;
}): {
  readonly nextText: string;
  readonly nextMentions: ReadonlyArray<SilanComposerMentionItem>;
  readonly nextNoteReference: SilanObjectRef | null;
  readonly noteReferenceChanged: boolean;
} {
  const nextText = removeMentionTokenFromText(input.text, input.mention.token);
  const nextMentions = input.selectedMentions.filter((item) => item.key !== input.mention.key);
  if (
    input.mention.noteId !== undefined &&
    input.noteReference?.objectId === input.mention.noteId
  ) {
    return {
      nextText,
      nextMentions,
      nextNoteReference: lastRemainingNoteRef(nextMentions),
      noteReferenceChanged: true,
    };
  }
  return {
    nextText,
    nextMentions,
    nextNoteReference: input.noteReference,
    noteReferenceChanged: false,
  };
}

export function clearAttachedNoteMention(input: {
  readonly text: string;
  readonly attachedNote: SilanObjectRef;
  readonly selectedMentions: ReadonlyArray<SilanComposerMentionItem>;
}): {
  readonly nextText: string;
  readonly nextMentions: ReadonlyArray<SilanComposerMentionItem>;
  readonly nextNoteReference: SilanObjectRef | null;
} {
  let nextText = input.text;
  const nextMentions: SilanComposerMentionItem[] = [];
  for (const mention of input.selectedMentions) {
    if (mention.noteId === input.attachedNote.objectId) {
      nextText = removeMentionTokenFromText(nextText, mention.token);
    } else {
      nextMentions.push(mention);
    }
  }
  return {
    nextText,
    nextMentions,
    nextNoteReference: lastRemainingNoteRef(nextMentions),
  };
}

export function formatSilanRecoveryFailureMessage(
  failure: unknown,
  gt: (text: string) => string,
): string {
  if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) {
    return gt("The conversation changed. Try again.");
  }
  if (
    hasSilanErrorTag(failure, "SilanRunRequestError") &&
    failure &&
    typeof failure === "object" &&
    "reason" in failure
  ) {
    switch (failure.reason) {
      case "busy":
        return gt("Wait for the current response before continuing.");
      case "unconfigured":
        return gt("The selected model is unavailable.");
      case "invalidContinuation":
        return gt("The conversation changed. Try again.");
      case "oversizedInput":
        return gt("Shorten the message to send it to the model.");
      default:
        break;
    }
  }
  return gt("Could not continue this turn. Try again.");
}
