import "../runtime/openuiEnv.ts";

import { createLibrary, defineComponent } from "@openuidev/lang-core";
import { reactive } from "@openuidev/lang-core/runtime";
import { z } from "zod";

import type { SilanStreamBlockKind } from "../types.ts";

// Field order is positional wire format and must match SILAN_STREAM_COMPONENT_FIELDS
// in @t3tools/contracts/silan/streamBlocks; apps/web tests the two stay in step.

export const SILAN_STREAM_BLOCK_PRIORITY: Readonly<Record<SilanStreamBlockKind, number>> = {
  PromptCard: 5,
  CompareTable: 4,
  ReentryBriefCard: 3,
  ArtifactCard: 2,
  InlineActionRow: 1,
};

const noopRender = () => null;
const text = z.string().max(2_000);
const id = z.string().max(64);

const Variant = defineComponent({
  name: "Variant",
  description: "One local preview a PromptCard can switch to without asking the model again.",
  props: z.object({ id, label: text, preview: text }),
  component: noopRender,
});

const Choice = defineComponent({
  name: "Choice",
  description: "One answer of a single-choice PromptCard.",
  props: z.object({ id, label: text, detail: text.optional() }),
  component: noopRender,
});

const CompareOption = defineComponent({
  name: "CompareOption",
  description:
    "One column of a CompareTable; preferenceSummary is saved to Space memory when picked.",
  props: z.object({
    id,
    label: text,
    cells: z.array(text),
    preferenceSummary: text.optional(),
  }),
  component: noopRender,
});

const PromptCard = defineComponent({
  name: "PromptCard",
  description:
    "Decision, single choice, or last-step confirmation before an outward or irreversible action.",
  props: z.object({
    question: text,
    summary: text.optional(),
    variants: z.array(Variant.ref).max(3).optional(),
    variant: reactive(id.optional()),
    choices: z.array(Choice.ref).max(4).optional(),
    confirmLabel: text.optional(),
    cancelLabel: text.optional(),
  }),
  component: noopRender,
});

const CompareTable = defineComponent({
  name: "CompareTable",
  description: "Borderless 2–4 column comparison along one axis; the user picks one column.",
  props: z.object({
    title: text,
    axis: text,
    rowLabels: z.array(text).min(1).max(6),
    options: z.array(CompareOption.ref).min(2).max(4),
    selectable: z.boolean().optional(),
  }),
  component: noopRender,
});

const InlineActionRow = defineComponent({
  name: "InlineActionRow",
  description: "One-line toggle or confirm for a single memory, Space rule, note, or reply.",
  props: z.object({
    label: text,
    actionKind: z.enum(["saveMemory", "toggleRule", "openNote", "reply"]),
    detail: text.optional(),
    payload: text.optional(),
    actionLabel: text.optional(),
    defaultChecked: z.boolean().optional(),
  }),
  component: noopRender,
});

const ArtifactCard = defineComponent({
  name: "ArtifactCard",
  description: "Handoff summary for a document, diff, or file longer than 12 lines.",
  props: z.object({
    title: text,
    summary: text,
    filePath: text.optional(),
    noteTitle: text.optional(),
    changeKind: z.enum(["reversibleApplied", "draft", "diff"]).optional(),
    reversibleNoteRevision: z.number().int().min(1).optional(),
    lineCount: z.number().int().min(0).optional(),
  }),
  component: noopRender,
});

const ReentryBriefCard = defineComponent({
  name: "ReentryBriefCard",
  description: "Three-sentence brief for a user returning after time away.",
  props: z.object({
    owed: text,
    dueOrArrived: text,
    awaitingDecision: text,
    primaryActionLabel: text.optional(),
  }),
  component: noopRender,
});

const components = [
  PromptCard,
  CompareTable,
  InlineActionRow,
  ArtifactCard,
  ReentryBriefCard,
  Variant,
  Choice,
  CompareOption,
] as const;

const silanStreamLibrary = createLibrary({
  id: "silan-stream-v12",
  root: "PromptCard",
  components: [...components],
});

export const SILAN_STREAM_LIBRARY_SCHEMA = silanStreamLibrary.toJSONSchema();

/** Prop schemas of the five primary cards; the parser checks types, these also check counts. */
export const SILAN_STREAM_PRIMARY_SCHEMAS: ReadonlyMap<string, z.ZodType> = new Map<
  SilanStreamBlockKind,
  z.ZodType
>([
  ["PromptCard", PromptCard.props],
  ["CompareTable", CompareTable.props],
  ["InlineActionRow", InlineActionRow.props],
  ["ArtifactCard", ArtifactCard.props],
  ["ReentryBriefCard", ReentryBriefCard.props],
]);

/** Positional field order per component, read from the Zod shapes the parser maps arguments with. */
export const SILAN_STREAM_LIBRARY_FIELDS: Readonly<Record<string, ReadonlyArray<string>>> =
  Object.fromEntries(
    components.map((component) => [component.name, Object.keys(component.props.shape)]),
  );
