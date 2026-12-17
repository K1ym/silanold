/** What the note AI flow does with a model's answer before it reaches a note
 *  block, and the guards around writing it. Pure: tested in
 *  silanNotesAi.logic.test.ts. */

// Selection text is capped by the wire contract at 16 KiB of UTF-8.
const SILAN_AI_SOURCE_MAX_BYTES = 16_000;

const PROSE_FENCE_LANGUAGES = new Set(["", "markdown", "md", "text", "txt", "plaintext"]);

// A preamble must name what it introduces ("改写后的内容", "the rewritten
// passage"), so a passage that itself starts "这是我们的目标：" is kept.
const LEADING_CHATTER = [
  // 好的，以下是改写后的内容： / 当然！这是扩写版本: / 以下为总结：
  /^(?:好的|好|当然|没问题|可以|行)?[！!，,。.\s]*(?:以下|下面|这)(?:是|为)[^\n：:]{0,24}?(?:改写|扩写|润色|重写|修改|总结|摘要|概括|整理|要点|内容|版本|结果|段落|文本)[^\n：:]{0,16}[：:]\s*/u,
  /^(?:好的|当然|没问题|可以)[！!，,。.]?\s*\n+/u,
  // Sure! Here's the rewritten passage: / Here is a summary:
  /^(?:sure|certainly|of course|okay|ok|absolutely)?[!,.\s]*(?:here(?: is|'s| are)|below is)[^\n:]{0,40}?(?:rewrit|revis|expand|summar|organiz|polish|version|passage|text|key points|bullet|result)[^\n:]{0,40}:\s*/iu,
  /^(?:sure|certainly|of course|okay|ok|absolutely)[!,.]?\s*\n+/iu,
];

// A closing line only when it talks to the reader as the assistant: "希望对你有帮助",
// "如需调整请告诉我" — never a note's own last line.
const TRAILING_CHATTER = [
  /\n+\s*希望(?:以上|这些|这)?(?:内容|回答|版本)?(?:对你|对您|能)(?:有所|有)?(?:帮助|帮到你|帮到您|有用)[！!。.~～]*$/u,
  /\n+\s*(?:如(?:果)?(?:还)?(?:需要|需)[^\n]{0,30}(?:告诉我|跟我说|我(?:可以|再|来))[^\n]{0,20})[！!。.~～]*$/u,
  /\n+\s*(?:let me know (?:if|whether)[^\n]*|(?:i )?hope (?:this|that) helps[^\n]*|feel free to ask[^\n]*)$/iu,
];

const WRAPPING_QUOTES: ReadonlyArray<readonly [string, string]> = [
  ["“", "”"],
  ['"', '"'],
  ["「", "」"],
  ["『", "』"],
];

/** The model's words only: no "好的，以下是改写后的内容：" before them, no
 *  "希望对你有帮助" after, no code fence or quotes around plain prose. Never
 *  returns less than nothing — an answer that is all chatter stays as it was. */
export function stripSilanAiMetaChatter(raw: string): string {
  const original = raw.trim();
  let text = original;
  const fenced = /^```([\w-]*)[^\S\n]*\n([\s\S]*?)\n?```$/u.exec(text);
  if (fenced && PROSE_FENCE_LANGUAGES.has(fenced[1]!.toLowerCase())) text = fenced[2]!.trim();

  for (let pass = 0; pass < 2; pass += 1) {
    for (const pattern of LEADING_CHATTER) text = text.replace(pattern, "").trimStart();
    for (const pattern of TRAILING_CHATTER) text = text.replace(pattern, "").trimEnd();
  }

  const refenced = /^```([\w-]*)[^\S\n]*\n([\s\S]*?)\n?```$/u.exec(text);
  if (refenced && PROSE_FENCE_LANGUAGES.has(refenced[1]!.toLowerCase())) {
    text = refenced[2]!.trim();
  }
  if (!text.includes("\n")) {
    for (const [open, close] of WRAPPING_QUOTES) {
      if (text.length > 2 && text.startsWith(open) && text.endsWith(close)) {
        const inner = text.slice(open.length, -close.length);
        if (!inner.includes(open) && !inner.includes(close)) text = inner.trim();
        break;
      }
    }
  }
  return text.trim() || original;
}

/** The note text a request may carry, cut on a character boundary to the
 *  contract's byte limit. */
export function clampSilanAiSource(text: string, maxBytes = SILAN_AI_SOURCE_MAX_BYTES): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += char.length;
  }
  return text.slice(0, end);
}

export type SilanRewriteStatus = "loading" | "ready" | "error" | "applied";

/** One press writes a preview once: only a ready preview that is not already
 *  being written. */
export function canCommitSilanRewrite(
  morph: { readonly status: SilanRewriteStatus; readonly preview: string } | null,
  inFlightKey: string | null,
  key: string,
): boolean {
  return (
    morph !== null &&
    morph.status === "ready" &&
    morph.preview.trim().length > 0 &&
    inFlightKey !== key
  );
}
