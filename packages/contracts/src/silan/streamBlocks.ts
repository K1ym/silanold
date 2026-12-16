import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";

/**
 * Inline OpenUI blocks an assistant reply may carry inside a fenced `openui` block.
 * V12 caps the vocabulary at these five monochrome primitives and one card per turn;
 * `@silan/stream` compiles the DSL and every surface decodes the props with these schemas.
 */
export const SILAN_STREAM_BLOCK_KINDS = [
  "PromptCard",
  "CompareTable",
  "InlineActionRow",
  "ArtifactCard",
  "ReentryBriefCard",
] as const;

export const SilanStreamBlockKind = Schema.Literals(SILAN_STREAM_BLOCK_KINDS);
export type SilanStreamBlockKind = typeof SilanStreamBlockKind.Type;

/** When a reply carries more than one card, the highest priority survives and the rest become prose. */
export const SILAN_STREAM_BLOCK_PRIORITY: Readonly<Record<SilanStreamBlockKind, number>> = {
  PromptCard: 5,
  CompareTable: 4,
  ReentryBriefCard: 3,
  ArtifactCard: 2,
  InlineActionRow: 1,
};

export const SILAN_STREAM_LIMITS = {
  maxCardsPerTurn: 1,
  compareMinOptions: 2,
  compareMaxOptions: 4,
  compareMaxRows: 6,
  promptMaxVariants: 3,
  promptMaxChoices: 4,
  artifactMinLines: 12,
  textMaxLength: 2_000,
} as const;

const BlockText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(SILAN_STREAM_LIMITS.textMaxLength),
);
const BlockId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

export const SilanStreamVariant = Schema.Struct({
  id: BlockId,
  label: BlockText,
  preview: BlockText,
});
export type SilanStreamVariant = typeof SilanStreamVariant.Type;

export const SilanStreamChoice = Schema.Struct({
  id: BlockId,
  label: BlockText,
  detail: Schema.optionalKey(BlockText),
});
export type SilanStreamChoice = typeof SilanStreamChoice.Type;

export const SilanCompareOption = Schema.Struct({
  id: BlockId,
  label: BlockText,
  cells: Schema.Array(Schema.String.check(Schema.isMaxLength(SILAN_STREAM_LIMITS.textMaxLength))),
  preferenceSummary: Schema.optionalKey(BlockText),
});
export type SilanCompareOption = typeof SilanCompareOption.Type;

export const SilanPromptCardBlock = Schema.Struct({
  kind: Schema.Literal("PromptCard"),
  question: BlockText,
  summary: Schema.optionalKey(BlockText),
  variants: Schema.optionalKey(
    Schema.Array(SilanStreamVariant).check(
      Schema.isMaxLength(SILAN_STREAM_LIMITS.promptMaxVariants),
    ),
  ),
  /** Selected variant id; bound to a `$variable` so switching never calls the model. */
  variant: Schema.optionalKey(BlockId),
  choices: Schema.optionalKey(
    Schema.Array(SilanStreamChoice).check(Schema.isMaxLength(SILAN_STREAM_LIMITS.promptMaxChoices)),
  ),
  confirmLabel: Schema.optionalKey(BlockText),
  cancelLabel: Schema.optionalKey(BlockText),
});
export type SilanPromptCardBlock = typeof SilanPromptCardBlock.Type;

export const SilanCompareTableBlock = Schema.Struct({
  kind: Schema.Literal("CompareTable"),
  title: BlockText,
  axis: BlockText,
  rowLabels: Schema.Array(BlockText).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(SILAN_STREAM_LIMITS.compareMaxRows),
  ),
  options: Schema.Array(SilanCompareOption).check(
    Schema.isMinLength(SILAN_STREAM_LIMITS.compareMinOptions),
    Schema.isMaxLength(SILAN_STREAM_LIMITS.compareMaxOptions),
  ),
  selectable: Schema.optionalKey(Schema.Boolean),
});
export type SilanCompareTableBlock = typeof SilanCompareTableBlock.Type;

export const SilanInlineActionKind = Schema.Literals([
  "saveMemory",
  "toggleRule",
  "openNote",
  "reply",
]);
export type SilanInlineActionKind = typeof SilanInlineActionKind.Type;

export const SilanInlineActionRowBlock = Schema.Struct({
  kind: Schema.Literal("InlineActionRow"),
  label: BlockText,
  actionKind: SilanInlineActionKind,
  detail: Schema.optionalKey(BlockText),
  /** Memory body, note title, or reply text; defaults to `label`. */
  payload: Schema.optionalKey(BlockText),
  actionLabel: Schema.optionalKey(BlockText),
  defaultChecked: Schema.optionalKey(Schema.Boolean),
});
export type SilanInlineActionRowBlock = typeof SilanInlineActionRowBlock.Type;

export const SilanArtifactChangeKind = Schema.Literals(["reversibleApplied", "draft", "diff"]);
export type SilanArtifactChangeKind = typeof SilanArtifactChangeKind.Type;

export const SilanArtifactCardBlock = Schema.Struct({
  kind: Schema.Literal("ArtifactCard"),
  title: BlockText,
  summary: BlockText,
  filePath: Schema.optionalKey(BlockText),
  noteTitle: Schema.optionalKey(BlockText),
  changeKind: Schema.optionalKey(SilanArtifactChangeKind),
  reversibleNoteRevision: Schema.optionalKey(PositiveInt),
  lineCount: Schema.optionalKey(NonNegativeInt),
});
export type SilanArtifactCardBlock = typeof SilanArtifactCardBlock.Type;

export const SilanReentryBriefCardBlock = Schema.Struct({
  kind: Schema.Literal("ReentryBriefCard"),
  owed: BlockText,
  dueOrArrived: BlockText,
  awaitingDecision: BlockText,
  primaryActionLabel: Schema.optionalKey(BlockText),
});
export type SilanReentryBriefCardBlock = typeof SilanReentryBriefCardBlock.Type;

export const SilanStreamBlock = Schema.Union([
  SilanPromptCardBlock,
  SilanCompareTableBlock,
  SilanInlineActionRowBlock,
  SilanArtifactCardBlock,
  SilanReentryBriefCardBlock,
]);
export type SilanStreamBlock = typeof SilanStreamBlock.Type;

/**
 * Positional argument order of every OpenUI component, primary cards and their
 * sub-components alike. The model writes positional calls, so this order is wire
 * format: the `@silan/stream` library and the server guidance must both follow it.
 */
export const SILAN_STREAM_COMPONENT_FIELDS = {
  PromptCard: [
    "question",
    "summary",
    "variants",
    "variant",
    "choices",
    "confirmLabel",
    "cancelLabel",
  ],
  Variant: ["id", "label", "preview"],
  Choice: ["id", "label", "detail"],
  CompareTable: ["title", "axis", "rowLabels", "options", "selectable"],
  CompareOption: ["id", "label", "cells", "preferenceSummary"],
  InlineActionRow: ["label", "actionKind", "detail", "payload", "actionLabel", "defaultChecked"],
  ArtifactCard: [
    "title",
    "summary",
    "filePath",
    "noteTitle",
    "changeKind",
    "reversibleNoteRevision",
    "lineCount",
  ],
  ReentryBriefCard: ["owed", "dueOrArrived", "awaitingDecision", "primaryActionLabel"],
} as const satisfies Readonly<Record<string, ReadonlyArray<string>>>;

export type SilanStreamComponentName = keyof typeof SILAN_STREAM_COMPONENT_FIELDS;

export const decodeSilanStreamBlock = Schema.decodeUnknownOption(SilanStreamBlock);
