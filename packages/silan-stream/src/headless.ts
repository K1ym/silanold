import "./runtime/openuiEnv.ts";

export {
  blockToProse,
  compileAssistantReply,
  compileOpenUiBlock,
  extractPlainTextFallback,
  hasOpenUiMarker,
  replyToPlainMarkdown,
  type SilanBlockCompileResult,
} from "./compiler/index.ts";
export { SILAN_STREAM_BLOCK_PRIORITY, SILAN_STREAM_LIBRARY_FIELDS } from "./library/index.ts";
export {
  SILAN_RECEIPT_UNDO_WINDOW_MS,
  applyInlineCardAction,
  createInlineCardState,
  promptVariantBinding,
  resolvePromptVariant,
  type SilanInlineCardAction,
  type SilanInlineCardPhase,
  type SilanInlineCardState,
  type SilanPromptVariant,
} from "./state/transitions.ts";
export type {
  SilanCompiledBlock,
  SilanCompiledReply,
  SilanOpenUiSegment,
  SilanStreamBlockKind,
} from "./types.ts";
