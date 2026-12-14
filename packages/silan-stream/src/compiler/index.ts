import "../runtime/openuiEnv.ts";

import {
  createParser,
  createStreamingParser,
  isElementNode,
  type ElementNode,
  type ParseResult,
  type StreamParser,
} from "@openuidev/lang-core";

import { SILAN_PRIMARY_CARD_PRIORITY, silanOpenUILibrary } from "../library/index.ts";
import type {
  SilanCandidateCardInput,
  SilanCompiledTurnOutput,
  SilanPrimaryCardKind,
  SilanTurnCompileInput,
} from "../types.ts";

const LEADING_MACHINE_TIMING_LINE =
  /^\s*(?:(?:\u2728|⏱|⏳|>|›|\*|-)+\s*)?(?:(?:thought|thinking|reasoned|worked|ran|analyzed)\s+for\s+\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds|m|min)?|(?:思考了?|思考耗时|推理耗时|耗时|用时)\s*\d+(?:\.\d+)?\s*(?:毫秒|秒|ms|s))\s*(?:[›>»·:：\-|]+)?\s*/imu;

const INLINE_LEADING_TIMING_PREFIX =
  /^(?:\[\s*(?:耗时|thought|time)?\s*\d+(?:\.\d+)?\s*(?:ms|s|秒)\s*\]\s*)+/iu;

const SPARKLE_GLYPH = /\u2728/gu;

export interface SanitizedProseResult {
  readonly text: string;
  readonly strippedMachineHeader: boolean;
}

export function stripMachineTimingHeaders(raw: string): SanitizedProseResult {
  let current = raw.replace(/\r\n/gu, "\n");
  let stripped = false;

  const lines = current.split("\n");
  const cleanedLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (i === 0 || cleanedLines.length === 0) {
      const withoutLineTiming = line
        .replace(LEADING_MACHINE_TIMING_LINE, "")
        .replace(INLINE_LEADING_TIMING_PREFIX, "");
      if (withoutLineTiming !== line) {
        stripped = true;
      }
      if (withoutLineTiming.trim().length === 0 && line.trim().length > 0) {
        stripped = true;
        continue;
      }
      cleanedLines.push(withoutLineTiming);
    } else {
      cleanedLines.push(line);
    }
  }

  current = cleanedLines.join("\n");
  if (SPARKLE_GLYPH.test(current)) {
    current = current.replace(SPARKLE_GLYPH, "");
    stripped = true;
  }

  return {
    text: current.trim(),
    strippedMachineHeader: stripped,
  };
}

function encodeLangString(value: string): string {
  return JSON.stringify(value.replace(SPARKLE_GLYPH, ""));
}

function encodeLangStringArray(values: readonly string[]): string {
  return `[${values.map((item) => encodeLangString(item)).join(", ")}]`;
}

function encodeLangNumberArray(values: readonly number[]): string {
  return `[${values.map((num) => (Number.isFinite(num) ? String(num) : "0")).join(", ")}]`;
}

function collectCandidateCards(input: SilanTurnCompileInput): SilanCandidateCardInput[] {
  const candidates: SilanCandidateCardInput[] = [];
  if (input.cards) {
    for (const card of input.cards) {
      candidates.push(card);
    }
  }
  if (input.pulseSlip) {
    candidates.push({ ...input.pulseSlip, kind: "ProjectPulseSlip" });
  }
  if (input.manuscriptFolio) {
    candidates.push({ ...input.manuscriptFolio, kind: "ManuscriptFolioCard" });
  }
  if (input.editorialShift) {
    candidates.push({ ...input.editorialShift, kind: "EditorialShift" });
  }
  return candidates;
}

function normalizeProseList(
  prose: string | readonly string[] | undefined,
  leadingHeader: string | undefined,
): { paragraphs: string[]; strippedMachineHeader: boolean } {
  let stripped = false;

  if (leadingHeader && leadingHeader.trim().length > 0) {
    const headerCheck = stripMachineTimingHeaders(leadingHeader);
    if (headerCheck.strippedMachineHeader || headerCheck.text.length === 0) {
      stripped = true;
    }
  }

  const rawList = typeof prose === "string" ? [prose] : prose ? [...prose] : [];
  const paragraphs: string[] = [];

  for (const item of rawList) {
    const cleaned = stripMachineTimingHeaders(item);
    if (cleaned.strippedMachineHeader) stripped = true;
    if (cleaned.text.length > 0) {
      paragraphs.push(cleaned.text);
    }
  }

  return { paragraphs, strippedMachineHeader: stripped };
}

export function compileTurnDetailed(turnInput: SilanTurnCompileInput): SilanCompiledTurnOutput {
  const { paragraphs, strippedMachineHeader } = normalizeProseList(
    turnInput.prose,
    turnInput.leadingHeader,
  );
  const candidates = collectCandidateCards(turnInput);

  let winningIdx = -1;
  let winningPriority = 0;
  candidates.forEach((candidate, idx) => {
    const priority = SILAN_PRIMARY_CARD_PRIORITY[candidate.kind];
    if (priority > winningPriority) {
      winningPriority = priority;
      winningIdx = idx;
    }
  });

  const winningCard = winningIdx >= 0 ? candidates[winningIdx] : undefined;
  const downgradedCardKinds: SilanPrimaryCardKind[] = [];

  const mergedPills: string[] = [...(turnInput.sources?.pills ?? [])];
  const mergedExcerpts: string[] = [...(turnInput.sources?.excerpts ?? [])];

  const pushUnique = (target: string[], item: string | undefined) => {
    const clean = item ? stripMachineTimingHeaders(item).text : "";
    if (clean.length > 0 && !target.includes(clean)) {
      target.push(clean);
    }
  };

  candidates.forEach((candidate, idx) => {
    if (idx === winningIdx) return;
    downgradedCardKinds.push(candidate.kind);
    if (candidate.kind === "EditorialShift") {
      const badge = stripMachineTimingHeaders(candidate.badge).text;
      paragraphs.push(
        `${badge}：重算后为 ${candidate.currentValue}（原口径 ${candidate.previousValue}）。`,
      );
      pushUnique(mergedPills, candidate.sourcePill);
      pushUnique(mergedExcerpts, candidate.sourceExcerpt);
    } else if (candidate.kind === "ManuscriptFolioCard") {
      const title = stripMachineTimingHeaders(candidate.title).text;
      const kicker = stripMachineTimingHeaders(candidate.kicker).text;
      paragraphs.push(`另已在《${title}》同步留痕（${kicker}）。`);
      pushUnique(mergedPills, candidate.sourcePill ?? title);
    } else {
      const title = stripMachineTimingHeaders(candidate.draftTitle).text;
      const draft = stripMachineTimingHeaders(candidate.calmDraft).text;
      paragraphs.push(`${title}：${draft}`);
    }
  });

  const rootRefs: string[] = [];
  const statements: string[] = [];
  const stateDecls: string[] = [];

  const bookmarks = turnInput.bookmarks ?? [];
  bookmarks.forEach((bm, idx) => {
    const ref = `bm${idx + 1}`;
    rootRefs.push(ref);
    const title = stripMachineTimingHeaders(bm.title).text;
    const domain = stripMachineTimingHeaders(bm.domain).text;
    const args = [encodeLangString(title), encodeLangString(domain)];
    if (bm.monogram !== undefined || bm.url !== undefined) {
      args.push(encodeLangString(bm.monogram ?? ""));
    }
    if (bm.url !== undefined) {
      args.push(encodeLangString(bm.url));
    }
    statements.push(`${ref} = LinkBookmark(${args.join(", ")})`);
  });

  if (paragraphs.length === 0 && !winningCard && bookmarks.length === 0) {
    paragraphs.push("已核对妥当。");
  }

  paragraphs.forEach((para, idx) => {
    const ref = `p${idx + 1}`;
    rootRefs.push(ref);
    statements.push(`${ref} = Prose(${encodeLangString(para)})`);
  });

  if (winningCard) {
    const cardRef = "card";
    rootRefs.push(cardRef);

    if (winningCard.kind === "EditorialShift") {
      const args = [
        encodeLangString(stripMachineTimingHeaders(winningCard.currentValue).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.previousValue).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.badge).text),
        encodeLangNumberArray(winningCard.segments),
      ];
      if (winningCard.legends && winningCard.legends.length > 0) {
        args.push(
          encodeLangStringArray(
            winningCard.legends.map((item) => stripMachineTimingHeaders(item).text),
          ),
        );
      }
      statements.push(`${cardRef} = EditorialShift(${args.join(", ")})`);
      pushUnique(mergedPills, winningCard.sourcePill);
      pushUnique(mergedExcerpts, winningCard.sourceExcerpt);
    } else if (winningCard.kind === "ManuscriptFolioCard") {
      const args = [
        encodeLangString(stripMachineTimingHeaders(winningCard.title).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.kicker).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.excerpt).text),
      ];
      if (
        winningCard.folioId !== undefined ||
        winningCard.revertedKicker !== undefined ||
        winningCard.revertedExcerpt !== undefined
      ) {
        args.push(encodeLangString(winningCard.folioId ?? "folio-main"));
      }
      if (winningCard.revertedKicker !== undefined || winningCard.revertedExcerpt !== undefined) {
        args.push(encodeLangString(winningCard.revertedKicker ?? "已恢复原句"));
      }
      if (winningCard.revertedExcerpt !== undefined) {
        args.push(encodeLangString(winningCard.revertedExcerpt));
      }
      statements.push(`${cardRef} = ManuscriptFolioCard(${args.join(", ")})`);
      pushUnique(mergedPills, winningCard.sourcePill);
    } else {
      const defaultTone = winningCard.defaultTone ?? "calm";
      stateDecls.push(`$tone = ${encodeLangString(defaultTone)}`);
      const tileRefs: string[] = [];
      winningCard.tiles.forEach((tile, idx) => {
        const tRef = `tile${idx + 1}`;
        tileRefs.push(tRef);
        statements.push(
          `${tRef} = PulseTile(${encodeLangString(tile.label)}, ${encodeLangString(tile.value)}, ${encodeLangString(tile.status)}, ${encodeLangString(tile.tone ?? "neutral")})`,
        );
      });
      const slipArgs = [
        `[${tileRefs.join(", ")}]`,
        encodeLangString(stripMachineTimingHeaders(winningCard.draftTitle).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.calmDraft).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.softDraft).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.actionLabel).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.receiptText).text),
        encodeLangString(stripMachineTimingHeaders(winningCard.footnote ?? "").text),
        "$tone",
        encodeLangString(winningCard.slipId ?? "slip-main"),
      ];
      statements.push(`${cardRef} = ProjectPulseSlip(${slipArgs.join(", ")})`);
    }
  }

  if (mergedPills.length > 0) {
    const srcRef = "sources";
    rootRefs.push(srcRef);
    const srcArgs = [encodeLangStringArray(mergedPills)];
    if (mergedExcerpts.length > 0 || turnInput.sources?.sourceGroupId !== undefined) {
      srcArgs.push(encodeLangStringArray(mergedExcerpts));
    }
    if (turnInput.sources?.sourceGroupId !== undefined) {
      srcArgs.push(encodeLangString(turnInput.sources.sourceGroupId));
    }
    statements.push(`${srcRef} = SourcePills(${srcArgs.join(", ")})`);
  }

  const rootArgs = [`[${rootRefs.join(", ")}]`];
  if (turnInput.timeKicker) {
    const cleanTime = stripMachineTimingHeaders(turnInput.timeKicker).text;
    if (cleanTime.length > 0) {
      rootArgs.push(encodeLangString(cleanTime));
    }
  }
  const rootLine = `root = Turn(${rootArgs.join(", ")})`;

  const openuiLang = [...stateDecls, rootLine, ...statements].join("\n");

  return {
    openuiLang,
    selectedCardKind: winningCard?.kind ?? null,
    downgradedCardKinds,
    strippedMachineHeader,
  };
}

export function compileTurnToOpenUILang(turnInput: SilanTurnCompileInput): string {
  return compileTurnDetailed(turnInput).openuiLang;
}

const SILAN_LIBRARY_JSON_SCHEMA = silanOpenUILibrary.toJSONSchema();
const SILAN_STATIC_PARSER = createParser(SILAN_LIBRARY_JSON_SCHEMA, "Turn");

export function createSilanStreamParser(): StreamParser {
  return createStreamingParser(SILAN_LIBRARY_JSON_SCHEMA, "Turn");
}

function elementHasRenderableContent(root: ElementNode | null): boolean {
  if (!root) return false;
  if (root.typeName !== "Turn") {
    return Boolean(silanOpenUILibrary.components[root.typeName]);
  }
  const items = root.props["items"];
  if (!Array.isArray(items)) return false;
  return items.some(
    (child) => isElementNode(child) && Boolean(silanOpenUILibrary.components[child.typeName]),
  );
}

export function extractPlainTextFallback(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) return "";

  const quotedMatches = [...trimmed.matchAll(/"((?:\\.|[^"\\])*)"/gu)]
    .map((m) => {
      try {
        return JSON.parse(`"${m[1] ?? ""}"`) as string;
      } catch {
        return m[1] ?? "";
      }
    })
    .map((s) => stripMachineTimingHeaders(s).text)
    .filter((s) => s.length > 0 && !/^(?:calm|soft|ok|warn|neutral|folio-|slip-)/u.test(s));

  const nonDslLines = trimmed
    .split(/\r?\n/gu)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !/^(?:\$[a-zA-Z_]\w*|[a-zA-Z_]\w*)\s*=\s*[A-Z$[]/u.test(line))
    .map((line) =>
      line
        .replace(/^[a-zA-Z_$][\w$]*\s*=\s*[A-Za-z_]\w*\s*\(/u, "")
        .replace(/[)\]]+$/u, "")
        .replace(/^["']|["']$/gu, "")
        .trim(),
    )
    .map((line) => stripMachineTimingHeaders(line).text)
    .filter((line) => line.length > 0);

  if (nonDslLines.length > 0) {
    return nonDslLines.join("\n\n");
  }
  if (quotedMatches.length > 0) {
    return quotedMatches.join("\n\n");
  }
  return stripMachineTimingHeaders(trimmed).text;
}

export interface SafeOpenUIParseSummary {
  readonly parseResult: ParseResult | null;
  readonly canRenderOpenUI: boolean;
  readonly fallbackPlainText: string;
}

export function parseOpenUILangSafely(
  rawInput: string,
  options?: {
    readonly isStreaming?: boolean | undefined;
    readonly streamParser?: StreamParser | undefined;
  },
): SafeOpenUIParseSummary {
  const source = rawInput.trim();
  if (source.length === 0) {
    return {
      parseResult: null,
      canRenderOpenUI: false,
      fallbackPlainText: "",
    };
  }

  try {
    const isStreaming = options?.isStreaming === true;
    const result = options?.streamParser
      ? options.streamParser.set(rawInput, !isStreaming)
      : isStreaming
        ? createSilanStreamParser().set(rawInput, false)
        : SILAN_STATIC_PARSER.parse(rawInput);

    const hasRoot = elementHasRenderableContent(result.root);
    if (hasRoot) {
      return {
        parseResult: result,
        canRenderOpenUI: true,
        fallbackPlainText: "",
      };
    }

    if (isStreaming && result.root?.typeName === "Turn") {
      return {
        parseResult: result,
        canRenderOpenUI: false,
        fallbackPlainText: "",
      };
    }

    return {
      parseResult: result,
      canRenderOpenUI: false,
      fallbackPlainText: extractPlainTextFallback(rawInput),
    };
  } catch {
    return {
      parseResult: null,
      canRenderOpenUI: false,
      fallbackPlainText: extractPlainTextFallback(rawInput),
    };
  }
}

export function sliceOpenUILangByLines(openuiLang: string): readonly string[] {
  const lines = openuiLang.split(/\r?\n/gu).filter((line) => line.trim().length > 0);
  const cumulative: string[] = [];
  let acc = "";
  for (const line of lines) {
    acc = acc.length === 0 ? line : `${acc}\n${line}`;
    cumulative.push(acc);
  }
  return cumulative;
}
