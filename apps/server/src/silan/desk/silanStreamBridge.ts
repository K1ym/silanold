// @effect-diagnostics nodeBuiltinImport:off -- Resolves @silan/stream for raw Node dev mode and Vitest without pulling TSX files into server tsconfig.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import type {
  SilanCanvasDocument,
  SilanCompiledTurnOutput,
  SilanHalfStepMarginNote,
  SilanLinkBookmarkInput,
  SilanMemoryEntry,
  SilanReversibleRevision,
  SilanStreamTurnItem,
  SilanTopicItem,
  SilanTurnCompileInput,
} from "../../../../../packages/silan-stream/src/types.ts";

export type {
  SilanCanvasDocument,
  SilanCompiledTurnOutput,
  SilanHalfStepMarginNote,
  SilanLinkBookmarkInput,
  SilanMemoryEntry,
  SilanReversibleRevision,
  SilanStreamTurnItem,
  SilanTopicItem,
  SilanTurnCompileInput,
};

export interface SafeOpenUIParseSummary {
  readonly parseResult: unknown;
  readonly canRenderOpenUI: boolean;
  readonly fallbackPlainText: string;
}

interface SilanStreamExports {
  readonly DEFAULT_SILAN_BASELINE_TURNS: readonly SilanStreamTurnItem[];
  readonly DEFAULT_SILAN_CANVAS_DOCUMENT: SilanCanvasDocument;
  readonly DEFAULT_SILAN_MEMORIES: readonly SilanMemoryEntry[];
  readonly DEFAULT_SILAN_MODELS: readonly string[];
  readonly DEFAULT_SILAN_TOPICS: readonly SilanTopicItem[];
  readonly compileTurnToOpenUILang: (input: SilanTurnCompileInput) => string;
  readonly extractBareUrlBookmark: (rawText: string) => SilanLinkBookmarkInput | null;
  readonly parseOpenUILangSafely: (
    rawInput: string,
    options?: { readonly isStreaming?: boolean | undefined },
  ) => SafeOpenUIParseSummary;
  readonly resolveInStreamControlReply: (input: string) => string;
  readonly sliceOpenUILangByLines: (openuiLang: string) => readonly string[];
}

function skipJsxTagTree(src: string, startIdx: number): number {
  let i = startIdx;
  let tagDepth = 0;
  while (i < src.length) {
    if (src[i] !== "<") {
      if (src[i] === "{") {
        let braceDepth = 1;
        i += 1;
        while (i < src.length && braceDepth > 0) {
          const ch = src[i]!;
          if (ch === "'" || ch === '"' || ch === "`") {
            const quote = ch;
            i += 1;
            while (i < src.length && src[i] !== quote) {
              if (src[i] === "\\") i += 1;
              i += 1;
            }
          } else if (ch === "{") braceDepth += 1;
          else if (ch === "}") braceDepth -= 1;
          i += 1;
        }
        continue;
      }
      i += 1;
      continue;
    }

    const isClosing = src[i + 1] === "/";
    let j = i + (isClosing ? 2 : 1);
    let braceDepth = 0;
    while (j < src.length) {
      const ch = src[j]!;
      if (ch === "'" || ch === '"' || ch === "`") {
        const quote = ch;
        j += 1;
        while (j < src.length && src[j] !== quote) {
          if (src[j] === "\\") j += 1;
          j += 1;
        }
        j += 1;
        continue;
      }
      if (ch === "{") braceDepth += 1;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === ">" && braceDepth === 0) break;
      j += 1;
    }
    const selfClosing = !isClosing && src[j - 1] === "/";
    if (isClosing) {
      tagDepth -= 1;
    } else if (!selfClosing) {
      tagDepth += 1;
    }
    i = j + 1;
    if (tagDepth <= 0) return i;
  }
  return i;
}

function eraseJsxForNodeServer(source: string): string {
  let out = "";
  let i = 0;
  let prevToken = "";

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      const end = nl === -1 ? source.length : nl + 1;
      out += source.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close === -1 ? source.length : close + 2;
      out += source.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      let j = i + 1;
      while (j < source.length && source[j] !== quote) {
        if (source[j] === "\\") j += 1;
        j += 1;
      }
      const end = Math.min(source.length, j + 1);
      out += source.slice(i, end);
      prevToken = "lit";
      i = end;
      continue;
    }
    if (
      ch === "<" &&
      (source[i + 1] === ">" || /[A-Za-z]/u.test(source[i + 1] ?? "")) &&
      (prevToken === "return" ||
        prevToken === "=>" ||
        prevToken === "(" ||
        prevToken === "?" ||
        prevToken === ":" ||
        prevToken === "," ||
        prevToken === "[" ||
        prevToken === "&&" ||
        prevToken === "||" ||
        prevToken === "??" ||
        prevToken === "=")
    ) {
      i = skipJsxTagTree(source, i);
      out += "(null)";
      prevToken = "expr";
      continue;
    }
    if (/\s/u.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }
    if (/[A-Za-z_$]/u.test(ch)) {
      let j = i + 1;
      while (j < source.length && /[A-Za-z0-9_$]/u.test(source[j]!)) j += 1;
      const word = source.slice(i, j);
      out += word;
      prevToken = word;
      i = j;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === "=>" || two === "&&" || two === "||" || two === "??") {
      out += two;
      prevToken = two;
      i += 2;
      continue;
    }
    out += ch;
    prevToken = ch;
    i += 1;
  }
  return out;
}

const isVitestRuntime = "__vitest_worker__" in globalThis || Boolean(process.env.VITEST);

if (!isVitestRuntime) {
  NodeModule.registerHooks({
    load(url, context, nextLoad) {
      if (!url.endsWith(".tsx") || !url.includes("/silan-stream/")) {
        return nextLoad(url, context);
      }
      const raw = NodeFS.readFileSync(NodeURL.fileURLToPath(url), "utf8");
      const withoutJsx = eraseJsxForNodeServer(raw);
      const stripped = NodeModule.stripTypeScriptTypes(withoutJsx, { mode: "strip" });
      return {
        format: "module",
        source: stripped,
        shortCircuit: true,
      };
    },
  });
}

const silanStreamEntryUrl = import.meta.resolve("@silan/stream");
const loadedStream = (await import(silanStreamEntryUrl)) as SilanStreamExports;

export const DEFAULT_SILAN_BASELINE_TURNS = loadedStream.DEFAULT_SILAN_BASELINE_TURNS;
export const DEFAULT_SILAN_CANVAS_DOCUMENT = loadedStream.DEFAULT_SILAN_CANVAS_DOCUMENT;
export const DEFAULT_SILAN_MEMORIES = loadedStream.DEFAULT_SILAN_MEMORIES;
export const DEFAULT_SILAN_MODELS = loadedStream.DEFAULT_SILAN_MODELS;
export const DEFAULT_SILAN_TOPICS = loadedStream.DEFAULT_SILAN_TOPICS;
export const compileTurnToOpenUILang = loadedStream.compileTurnToOpenUILang;
export const extractBareUrlBookmark = loadedStream.extractBareUrlBookmark;
export const parseOpenUILangSafely = loadedStream.parseOpenUILangSafely;
export const resolveInStreamControlReply = loadedStream.resolveInStreamControlReply;
export const sliceOpenUILangByLines = loadedStream.sliceOpenUILangByLines;
