import type {
  SilanHalfStepMarginNote,
  SilanLinkBookmarkInput,
  SilanReversibleRevision,
  SilanToneMode,
} from "../types.ts";

export interface SilanPulseSlipState {
  readonly tone: SilanToneMode;
  readonly sent: boolean;
}

export type SilanPulseSlipAction =
  | { readonly type: "switchTone"; readonly tone: SilanToneMode }
  | { readonly type: "send" }
  | { readonly type: "undo" };

export function createPulseSlipState(defaultTone: SilanToneMode = "calm"): SilanPulseSlipState {
  return { tone: defaultTone, sent: false };
}

export function applyPulseSlipAction(
  state: SilanPulseSlipState,
  action: SilanPulseSlipAction,
): SilanPulseSlipState {
  switch (action.type) {
    case "switchTone":
      return state.tone === action.tone ? state : { ...state, tone: action.tone };
    case "send":
      return state.sent ? state : { ...state, sent: true };
    case "undo":
      return !state.sent ? state : { ...state, sent: false };
  }
}

export function resolvePulseDraftText(
  calmDraft: string,
  softDraft: string | undefined,
  tone: SilanToneMode,
): string {
  if (tone === "soft" && softDraft && softDraft.trim().length > 0) {
    return softDraft;
  }
  return calmDraft;
}

export type SilanReversibleRevisionAction =
  | { readonly type: "toggleSource" }
  | { readonly type: "revert" }
  | { readonly type: "restore" }
  | { readonly type: "continueEditing" };

export function applyReversibleRevisionAction(
  revision: SilanReversibleRevision,
  action: SilanReversibleRevisionAction,
): SilanReversibleRevision {
  switch (action.type) {
    case "toggleSource":
      if (revision.status === "reverted") return revision;
      return { ...revision, showSource: !revision.showSource };
    case "revert":
      if (revision.status === "reverted") return revision;
      return {
        ...revision,
        status: "reverted",
        showSource: false,
        rejectedCount: revision.rejectedCount + 1,
      };
    case "restore":
      if (revision.status !== "reverted") return revision;
      return {
        ...revision,
        status: "applied",
        showSource: false,
      };
    case "continueEditing":
      if (revision.status !== "applied") return revision;
      return {
        ...revision,
        status: "retained",
        showSource: false,
      };
  }
}

export type SilanHalfStepMarginAction =
  | { readonly type: "keep" }
  | { readonly type: "revert" }
  | { readonly type: "passWithoutClick" }
  | { readonly type: "reopen" };

export function applyHalfStepMarginAction(
  note: SilanHalfStepMarginNote,
  action: SilanHalfStepMarginAction,
): SilanHalfStepMarginNote {
  switch (action.type) {
    case "keep":
      return note.status === "kept" ? note : { ...note, status: "kept" };
    case "revert":
      return note.status === "reverted" ? note : { ...note, status: "reverted" };
    case "passWithoutClick": {
      if (note.status !== "pending") return note;
      const nextCount = note.glancePassCount + 1;
      return {
        ...note,
        glancePassCount: nextCount,
        status: nextCount >= 2 ? "archived" : "pending",
      };
    }
    case "reopen":
      return {
        ...note,
        status: "pending",
        glancePassCount: 0,
      };
  }
}

const BARE_URL_PATTERN = /^https?:\/\/[^\s<>"]+$/iu;

export function extractBareUrlBookmark(rawText: string): SilanLinkBookmarkInput | null {
  const trimmed = rawText.trim();
  if (!BARE_URL_PATTERN.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const domain = parsed.hostname.replace(/^www\./iu, "");
    const segments = parsed.pathname
      .split("/")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    const slug = segments.at(-1);
    const title = slug
      ? decodeURIComponent(slug)
          .replace(/[-_]+/gu, " ")
          .replace(/\b[a-z]/gu, (ch) => ch.toUpperCase())
      : domain;
    const initialSource = domain[0] ?? title[0] ?? "L";
    return {
      title,
      domain,
      monogram: initialSource.toUpperCase(),
      url: trimmed,
    };
  } catch {
    return null;
  }
}

export function resolveInStreamControlReply(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "停") return "已停手，当前在途核查与后台动作已冻结。";
  if (trimmed === "算了") return "好，这件事先放下，不继续往下推了。";
  if (trimmed.startsWith("别用")) return "记下了，后续不再引用这条材料或口径。";
  if (trimmed.startsWith("删掉")) return "已替你从当前案头记录里删掉。";
  return "记下了，照你说的口径办。";
}
