import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";

export type SilanFlowerStage = "thinking" | "streaming" | "settled";

export function resolveSilanFlowerStage(input: {
  readonly runStatus: SilanRunSummary["status"];
  readonly hasVisibleText: boolean;
  readonly bufferDraining: boolean;
}): SilanFlowerStage {
  if (input.runStatus === "queued" || (input.runStatus === "running" && !input.hasVisibleText)) {
    return "thinking";
  }
  if (input.runStatus === "running" || input.bufferDraining) {
    return "streaming";
  }
  return "settled";
}

const THOUGHT_BOLD_HEADING_RE = /(?:^|\n)[ \t]*(?:#{1,6}[ \t]+)?\*\*([^*\n]+?)\*\*/gu;

export function extractLatestSilanThoughtHeading(text: string, maxChars = 56): string | null {
  if (!text) return null;
  let latest: string | null = null;
  for (const match of text.matchAll(THOUGHT_BOLD_HEADING_RE)) {
    const cleaned = (match[1] ?? "")
      .replace(/\s+/gu, " ")
      .replace(/[:：]\s*$/u, "")
      .trim();
    if (cleaned.length > 0) {
      latest = cleaned;
    }
  }
  if (!latest) return null;
  const glyphs = Array.from(latest);
  if (glyphs.length <= maxChars) return latest;
  return `${glyphs.slice(0, maxChars).join("").trimEnd()}…`;
}

export function stepSilanStreamBuffer(input: {
  readonly targetLength: number;
  readonly displayedLength: number;
  readonly carry: number;
  readonly deltaMs: number;
  readonly runActive: boolean;
  readonly reducedMotion?: boolean;
}): {
  readonly displayedLength: number;
  readonly carry: number;
  readonly draining: boolean;
} {
  if (input.reducedMotion || input.targetLength <= input.displayedLength) {
    return {
      displayedLength: input.targetLength,
      carry: 0,
      draining: false,
    };
  }
  const dtSeconds = Math.min(0.064, Math.max(0.004, input.deltaMs / 1000));
  const backlog = input.targetLength - input.displayedLength;
  const charsPerSecond = input.runActive
    ? Math.max(48, backlog * 6.5)
    : Math.max(120, backlog * 14);
  const totalAdvance = input.carry + charsPerSecond * dtSeconds;
  const wholeChars = Math.floor(totalAdvance);
  const nextDisplayed = Math.min(input.targetLength, input.displayedLength + wholeChars);
  return {
    displayedLength: nextDisplayed,
    carry: nextDisplayed >= input.targetLength ? 0 : totalAdvance - wholeChars,
    draining: nextDisplayed < input.targetLength,
  };
}

export function sliceSilanCodePoints(
  codePoints: ReadonlyArray<string>,
  fullText: string,
  displayedLength: number,
): string {
  if (displayedLength >= codePoints.length) return fullText;
  if (displayedLength <= 0) return "";
  return codePoints.slice(0, displayedLength).join("");
}

export function formatTraceDurationSeconds(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return null;
  const seconds = Math.max(0.1, ms / 1000);
  return seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds));
}
