import "../runtime/openuiEnv.ts";

import { createParser, isElementNode } from "@openuidev/lang-core";

import {
  SILAN_STREAM_BLOCK_PRIORITY,
  SILAN_STREAM_LIBRARY_SCHEMA,
  SILAN_STREAM_PRIMARY_SCHEMAS,
} from "../library/schemas.ts";
import type {
  SilanCompiledBlock,
  SilanCompiledReply,
  SilanOpenUiSegment,
  SilanStreamBlockKind,
} from "../types.ts";

const parser = createParser(SILAN_STREAM_LIBRARY_SCHEMA, "PromptCard");

const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*openui[ \t]*$/iu;
const ANY_FENCE = /^ {0,3}(`{3,}|~{3,})/u;
const OPEN_TAG = /^\s*<openui>\s*$/iu;
const CLOSE_TAG = /^\s*<\/openui>\s*$/iu;
const LOCAL_VARIANT = "$variant";
const ROOT_KIND = /^\s*root\s*=\s*([A-Za-z]+)\s*\(/mu;
const OPENER_PREFIXES = ["```openui", "~~~openui", "<openui>"];

/**
 * Cheap gate so replies without OpenUI skip the compiler entirely. While streaming it
 * also catches a half-typed opener on the last line so it never flashes as a code block.
 */
export function hasOpenUiMarker(text: string, streaming = false): boolean {
  if (/openui>|(?:`{3,}|~{3,})[ \t]*openui/iu.test(text)) return true;
  if (!streaming) return false;
  return isPartialOpener(text.slice(text.lastIndexOf("\n") + 1));
}

function isPartialOpener(line: string): boolean {
  const trimmed = line.trim().toLowerCase();
  if (trimmed.length === 0) return false;
  return OPENER_PREFIXES.some((prefix) => prefix.startsWith(trimmed));
}

interface RawSegment {
  readonly kind: "prose" | "fence";
  readonly text: string;
  readonly closed: boolean;
}

function splitFences(markdown: string, streaming: boolean): RawSegment[] {
  const lines = markdown.replace(/\r\n/gu, "\n").split("\n");
  if (streaming && isPartialOpener(lines.at(-1) ?? "")) lines.pop();
  const segments: RawSegment[] = [];
  let prose: string[] = [];
  let fence: { readonly close: (line: string) => boolean; body: string[] } | null = null;
  let foreignFence: string | null = null;

  const flushProse = () => {
    if (prose.length > 0) segments.push({ kind: "prose", text: prose.join("\n"), closed: true });
    prose = [];
  };

  for (const line of lines) {
    if (fence) {
      if (fence.close(line)) {
        segments.push({ kind: "fence", text: fence.body.join("\n"), closed: true });
        fence = null;
      } else {
        fence.body.push(line);
      }
      continue;
    }
    if (foreignFence !== null) {
      prose.push(line);
      if (line.trim().startsWith(foreignFence) && line.trim().replace(/[`~]/gu, "") === "") {
        foreignFence = null;
      }
      continue;
    }
    const opener = OPEN_FENCE.exec(line);
    if (opener) {
      const marker = opener[1] ?? "```";
      flushProse();
      fence = {
        close: (candidate) => {
          const trimmed = candidate.trim();
          return trimmed.startsWith(marker) && trimmed.replace(/[`~]/gu, "") === "";
        },
        body: [],
      };
      continue;
    }
    if (OPEN_TAG.test(line)) {
      flushProse();
      fence = { close: (candidate) => CLOSE_TAG.test(candidate), body: [] };
      continue;
    }
    const other = ANY_FENCE.exec(line);
    if (other) foreignFence = other[1] ?? null;
    prose.push(line);
  }
  flushProse();
  if (fence) segments.push({ kind: "fence", text: fence.body.join("\n"), closed: false });
  return segments;
}

function isStateRef(value: unknown): value is { readonly k: "StateRef"; readonly n: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { k?: unknown }).k === "StateRef" &&
    typeof (value as { n?: unknown }).n === "string"
  );
}

function normalizeValue(value: unknown, state: Readonly<Record<string, unknown>>): unknown {
  if (isElementNode(value)) return normalizeProps(value.props, state).props;
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeValue(item, state))
      .filter((item) => item !== null && item !== undefined);
  }
  if (isStateRef(value)) return state[value.n];
  return value;
}

function normalizeProps(
  props: Readonly<Record<string, unknown>>,
  state: Readonly<Record<string, unknown>>,
): { props: Record<string, unknown>; bindings: Record<string, string> } {
  const normalized: Record<string, unknown> = {};
  const bindings: Record<string, string> = {};
  for (const [key, value] of Object.entries(props)) {
    if (isStateRef(value)) bindings[key] = value.n;
    const next = normalizeValue(value, state);
    if (next !== null && next !== undefined) normalized[key] = next;
  }
  return { props: normalized, bindings };
}

export type SilanBlockCompileResult =
  | { readonly ok: true; readonly block: SilanCompiledBlock }
  | { readonly ok: false; readonly fallback: string };

/** Compiles one complete fence body. Anything short of a valid primary card falls back to prose. */
export function compileOpenUiBlock(source: string): SilanBlockCompileResult {
  if (source.trim().length === 0) return { ok: false, fallback: "" };
  try {
    const result = parser.parse(source);
    const root = result.root;
    const schema = root ? SILAN_STREAM_PRIMARY_SCHEMAS.get(root.typeName) : undefined;
    if (!root || !schema || root.partial || result.meta.unresolved.length > 0) {
      return { ok: false, fallback: extractPlainTextFallback(source) };
    }
    const state: Record<string, unknown> = { ...result.stateDeclarations };
    const { props, bindings } = normalizeProps(root.props, state);
    if (!schema.safeParse(props).success) {
      return { ok: false, fallback: extractPlainTextFallback(source) };
    }
    const variants = props["variants"];
    if (root.typeName === "PromptCard" && Array.isArray(variants) && !bindings["variant"]) {
      // Variants stay switchable even when the model forgot the `$variable`.
      bindings["variant"] = LOCAL_VARIANT;
      state[LOCAL_VARIANT] = props["variant"] ?? (variants[0] as { id?: unknown } | undefined)?.id;
    }
    return {
      ok: true,
      block: { kind: root.typeName as SilanStreamBlockKind, props, bindings, state },
    };
  } catch {
    return { ok: false, fallback: extractPlainTextFallback(source) };
  }
}

const IDENTIFIER_LITERAL = /^[a-z][\w-]*$/u;

/** Readable text from broken DSL: its human strings only, never identifiers or syntax. */
export function extractPlainTextFallback(source: string): string {
  const strings: string[] = [];
  for (const match of source.matchAll(/"((?:\\.|[^"\\])*)"/gu)) {
    let value = match[1] ?? "";
    try {
      value = JSON.parse(`"${value}"`) as string;
    } catch {
      // Keep the raw escape sequence; it is still better than dropping the sentence.
    }
    const trimmed = value.trim();
    if (trimmed.length > 0 && !IDENTIFIER_LITERAL.test(trimmed)) strings.push(trimmed);
  }
  return strings.join("\n\n");
}

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): ReadonlyArray<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === "object")
    : [];

/** Markdown stand-in for a card: used when the one-card guardrail drops it and for copy text. */
export function blockToProse(block: SilanCompiledBlock): string {
  const p = block.props;
  const bullets = (items: ReadonlyArray<string>) =>
    items.filter((item) => item.length > 0).map((item) => `- ${item}`);
  const lines: string[] = [];
  switch (block.kind) {
    case "PromptCard": {
      lines.push(`**${str(p["question"])}**`);
      if (str(p["summary"])) lines.push("", str(p["summary"]));
      const items = [
        ...list(p["variants"]).map((v) => `${str(v["label"])}: ${str(v["preview"])}`),
        ...list(p["choices"]).map((c) =>
          str(c["detail"]) ? `${str(c["label"])}: ${str(c["detail"])}` : str(c["label"]),
        ),
      ];
      if (items.length > 0) lines.push("", ...bullets(items));
      break;
    }
    case "CompareTable": {
      const rows = Array.isArray(p["rowLabels"]) ? p["rowLabels"].map(str) : [];
      lines.push(`**${str(p["title"])}**`, "");
      lines.push(
        ...bullets(
          list(p["options"]).map((option) => {
            const cells = Array.isArray(option["cells"]) ? option["cells"].map(str) : [];
            const pairs = cells.map((cell, index) =>
              rows[index] ? `${rows[index]}: ${cell}` : cell,
            );
            return `**${str(option["label"])}**: ${pairs.filter(Boolean).join(" · ")}`;
          }),
        ),
      );
      break;
    }
    case "InlineActionRow":
      lines.push(
        ...bullets([
          str(p["detail"]) ? `${str(p["label"])} (${str(p["detail"])})` : str(p["label"]),
        ]),
      );
      break;
    case "ArtifactCard":
      lines.push(`**${str(p["title"])}**: ${str(p["summary"])}`);
      break;
    case "ReentryBriefCard":
      lines.push(
        [str(p["owed"]), str(p["dueOrArrived"]), str(p["awaitingDecision"])]
          .filter(Boolean)
          .join(" "),
      );
      break;
  }
  return lines.join("\n").trim();
}

function guessKind(source: string): SilanStreamBlockKind | null {
  const kind = ROOT_KIND.exec(source)?.[1];
  return kind && SILAN_STREAM_PRIMARY_SCHEMAS.has(kind) ? (kind as SilanStreamBlockKind) : null;
}

/**
 * Splits an assistant reply into prose and at most one card. Replies without a marker
 * come back as a single prose segment untouched. A fence still streaming becomes a
 * `pending` placeholder; one that fails to compile becomes its readable strings.
 */
export function compileAssistantReply(
  markdown: string,
  options?: { readonly streaming?: boolean | undefined },
): SilanCompiledReply {
  const streaming = options?.streaming === true;
  if (!hasOpenUiMarker(markdown, streaming)) {
    return {
      segments: [{ kind: "prose", text: markdown }],
      cardKind: null,
      degradedKinds: [],
      malformedCount: 0,
    };
  }

  type Draft =
    | SilanOpenUiSegment
    | { readonly kind: "candidate"; readonly block: SilanCompiledBlock };
  const drafts: Draft[] = [];
  let malformedCount = 0;
  for (const raw of splitFences(markdown, streaming)) {
    if (raw.kind === "prose") {
      drafts.push({ kind: "prose", text: raw.text });
      continue;
    }
    if (!raw.closed && streaming) {
      drafts.push({ kind: "pending", kindHint: guessKind(raw.text) });
      continue;
    }
    const compiled = compileOpenUiBlock(raw.text);
    if (compiled.ok) {
      drafts.push({ kind: "candidate", block: compiled.block });
    } else {
      malformedCount += 1;
      if (compiled.fallback.length > 0) drafts.push({ kind: "prose", text: compiled.fallback });
    }
  }

  let winner: SilanCompiledBlock | null = null;
  for (const draft of drafts) {
    if (draft.kind !== "candidate") continue;
    if (
      !winner ||
      SILAN_STREAM_BLOCK_PRIORITY[draft.block.kind] > SILAN_STREAM_BLOCK_PRIORITY[winner.kind]
    ) {
      winner = draft.block;
    }
  }
  // A second fence streaming after a finished card reserves no slot: a reply shows one card.
  const keepPending = winner === null;
  const degradedKinds: SilanStreamBlockKind[] = [];
  const segments: SilanOpenUiSegment[] = [];
  const pushProse = (text: string) => {
    const previous = segments.at(-1);
    if (previous?.kind === "prose") {
      segments[segments.length - 1] = { kind: "prose", text: `${previous.text}\n\n${text}` };
    } else {
      segments.push({ kind: "prose", text });
    }
  };
  for (const draft of drafts) {
    if (draft.kind === "candidate") {
      if (draft.block === winner) {
        segments.push({ kind: "block", block: draft.block });
      } else {
        degradedKinds.push(draft.block.kind);
        pushProse(blockToProse(draft.block));
      }
    } else if (draft.kind === "prose") {
      if (draft.text.trim().length > 0) pushProse(draft.text);
    } else if (keepPending) {
      segments.push(draft);
    }
  }
  return { segments, cardKind: winner?.kind ?? null, degradedKinds, malformedCount };
}

/** The reply as plain markdown, cards replaced by their prose, for copy and write-to-note. */
export function replyToPlainMarkdown(markdown: string): string {
  const compiled = compileAssistantReply(markdown);
  if (
    compiled.cardKind === null &&
    compiled.malformedCount === 0 &&
    compiled.segments.length === 1
  ) {
    const only = compiled.segments[0];
    if (only?.kind === "prose") return only.text;
  }
  return compiled.segments
    .map((segment) =>
      segment.kind === "prose"
        ? segment.text
        : segment.kind === "block"
          ? blockToProse(segment.block)
          : "",
    )
    .filter((text) => text.trim().length > 0)
    .join("\n\n");
}
