import { linkifyContent } from "../../core/autolink.ts";
import {
  inlinePlainText,
  isKeptLink,
  MENTION_CHAR,
  normalizeInlineContent,
  normalizeMention,
  replaceRange,
  sameInlineContent,
  setRangeMarks,
  sliceInlineContent,
  splitInlineContent,
} from "../../core/inline-content.ts";
import type { InlineContent, InlineMarks } from "../../core/types.ts";

interface Rule {
  pattern: RegExp;
  marks: InlineMarks;
}

/** Read code before any nested mark and bold before italic. A delimiter against a word leaves snake_case intact. */
const RULES: readonly Rule[] = [
  { pattern: /`([^`\n]+)`/, marks: { code: true } },
  { pattern: /\*\*\*([^*\n]+)\*\*\*/, marks: { bold: true, italic: true } },
  { pattern: /\*\*((?:[^*\n]|\*(?!\*))+)\*\*/, marks: { bold: true } },
  { pattern: /__((?:[^_\n]|_(?!_))+)__/, marks: { bold: true } },
  { pattern: /~~([^~\n]+)~~/, marks: { strike: true } },
  { pattern: /(?<![*\w])\*((?:[^*\n]|\*\*)+)\*/, marks: { italic: true } },
  { pattern: /(?<![_\w])_((?:[^_\n]|__)+)_/, marks: { italic: true } },
];

/** Each mark as its closing half is typed: closed at the caret. */
const CLOSED: readonly Rule[] = RULES.map((rule) => ({
  ...rule,
  pattern: new RegExp(`(?:${rule.pattern.source})$`),
}));

interface Reader {
  /** Global, read from where the line is up to. */
  pattern: RegExp;
  read(match: RegExpExecArray, marks: InlineMarks, mentions: boolean): InlineContent;
}

/** What a line of Markdown holds: its marks, each read again inside but
 *  code; a [link](…) to the web or a page; and the `<br>` a table's cell
 *  writes for a line break. */
const READERS: readonly Reader[] = [
  ...RULES.map((rule): Reader => ({
    pattern: new RegExp(rule.pattern.source, "g"),
    read: (match, marks, mentions) =>
      rule.marks.code
        ? [{ text: match[1]!, marks: { ...marks, ...rule.marks } }]
        : markdownRuns(match[1]!, { ...marks, ...rule.marks }, mentions),
  })),
  {
    pattern: /\\(\[\[(?:page|date):)/g,
    read: (match, marks, mentions) => [{ text: mentions ? match[1]! : match[0], marks }],
  },
  {
    pattern: /\[\[page:([A-Za-z0-9_-]{1,80})(?::([A-Za-z0-9_-]{1,96}))?(?:\|[^\]\n]*)?\]\]/g,
    read: (match, marks, mentions) =>
      mentions
        ? [
            {
              text: MENTION_CHAR,
              marks,
              mention: {
                kind: "page",
                page_id: match[1]!,
                ...(match[2] ? { block_id: match[2] } : {}),
              },
            },
          ]
        : [{ text: match[0], marks }],
  },
  {
    pattern: /\[\[date:(\d{4}-\d{2}-\d{2})\]\]/g,
    read: (match, marks, mentions) => {
      if (!mentions) return [{ text: match[0], marks }];
      const mention = normalizeMention({ kind: "date", date: match[1] });
      return mention ? [{ text: MENTION_CHAR, marks, mention }] : [{ text: match[0], marks }];
    },
  },
  {
    pattern: /!\[[^\]\n]*\]\(((?:[^\s()]|\([^\s()]*\))+)\)/g,
    read: (match, marks) => [{ text: match[0], marks: { ...marks, code: true } }],
  },
  {
    pattern: /\[([^\]\n]+)\]\(((?:[^\s()]|\([^\s()]*\))+)\)/g,
    read: (match, marks, mentions) =>
      isKeptLink(match[2]!)
        ? markdownRuns(match[1]!, { ...marks, link: match[2]! }, mentions)
        : [{ text: match[0], marks }],
  },
  { pattern: /<br\s*\/?>/gi, read: (_match, marks) => [{ text: "\n", marks }] },
];

/** `text` as runs, read left to right: at each step, the reader whose
 *  pattern starts first — the earlier in the list on a tie. */
function markdownRuns(text: string, marks: InlineMarks, mentions: boolean): InlineContent {
  const runs: InlineContent = [];
  for (let at = 0; ;) {
    let next: { match: RegExpExecArray; reader: Reader } | undefined;
    for (const reader of READERS) {
      reader.pattern.lastIndex = at;
      const match = reader.pattern.exec(text);
      if (match && (!next || match.index < next.match.index)) next = { match, reader };
    }
    if (!next) {
      runs.push({ text: text.slice(at), marks });
      return runs;
    }
    runs.push(
      { text: text.slice(at, next.match.index), marks },
      ...next.reader.read(next.match, marks, mentions),
    );
    at = next.match.index + next.match[0].length;
  }
}

/** A line of Markdown as words: its marks, its [links](…), its `<br>`s and
 *  the bare web addresses in it linked, as Markdown renderers link them. */
export function markdownInlineToContent(
  text: string,
  { mentions = true }: { mentions?: boolean } = {},
): InlineContent {
  return linkifyContent(normalizeInlineContent(markdownRuns(text, {}, mentions)));
}

/** Typing after a closing delimiter resumes the marks from before the opening delimiter. */
export interface TypingResume {
  /** Where the collapse left the caret. */
  at: number;
  /** The block's content as the collapse left it. */
  content: InlineContent;
  /** The marks in force where the delimiters were typed. */
  marks?: InlineMarks | undefined;
}

/** Collapses an inline Markdown delimiter pair the moment its closing half is
 *  typed: `**done**` becomes a bold run and the delimiters disappear, exactly
 *  as they do in Notion. Returns null when nothing closed at the caret. */
export function collapseInlineMarkdown(
  content: InlineContent,
  caret: number,
): { content: InlineContent; caret: number; resume: TypingResume } | null {
  const head = inlinePlainText(content).slice(0, caret);
  for (const rule of CLOSED) {
    const match = rule.pattern.exec(head);
    if (!match) continue;
    const start = caret - match[0].length;
    const collapsed = replaceRange(content, start, caret, match[1]!, rule.marks);
    const at = start + match[1]!.length;
    return {
      content: collapsed,
      caret: at,
      resume: {
        at,
        content: collapsed,
        marks: sliceInlineContent(content, start, start + 1)[0]?.marks,
      },
    };
  }
  return null;
}

/** While an input method composes, the caret may be anywhere inside the text being updated. */
export function resumeTyping(
  resume: TypingResume,
  content: InlineContent,
  caret: number,
): { content: InlineContent; changed: boolean } | null {
  const typed = inlinePlainText(content).length - inlinePlainText(resume.content).length;
  if (typed <= 0 || caret < resume.at || caret > resume.at + typed) return null;
  const [before, rest] = splitInlineContent(content, resume.at);
  const [, after] = splitInlineContent(rest, typed);
  const [wasBefore, wasAfter] = splitInlineContent(resume.content, resume.at);
  if (!sameInlineContent(before, wasBefore) || !sameInlineContent(after, wasAfter)) return null;
  const resumed = setRangeMarks(content, resume.at, resume.at + typed, resume.marks);
  return { content: resumed, changed: !sameInlineContent(resumed, content) };
}

/* What may follow a menu's trigger: words with single spaces between them,
   as Notion takes "/full page database" — but never a leading space, a
   double space, a line break or a mention, which all mean the writer has
   moved on. */
function menuQuery(query: string, longest: number): boolean {
  return query.length <= longest && !/^[\s\u00a0]|[\s\u00a0]{2}|\n|\u2063/.test(query);
}

/** The `/` (or `、`, what a Chinese input method types for that key) that
 *  opened the slash menu, and everything typed after it. It only counts at the
 *  start of the block or after whitespace, so a URL never opens the menu. */
export function slashQueryAt(text: string, caret: number): { from: number; query: string } | null {
  const head = text.slice(0, caret);
  const opener = (mark: string) => {
    const at = head.lastIndexOf(mark);
    return at === 0 || (at > 0 && /[\s\u00a0]/.test(head.charAt(at - 1))) ? at : -1;
  };
  const from = Math.max(opener("/"), opener("、"));
  if (from < 0) return null;
  const query = head.slice(from + 1);
  if (!menuQuery(query, 32)) return null;
  return { from, query };
}

export type MentionTrigger = "@" | "[[";

/** The `@` or `[[` that opened the mention menu, and what has been typed
 *  since. An `@` counts only at the start of the block or after whitespace,
 *  so an email address never opens it; `[[` counts anywhere. Whichever is
 *  nearer the caret wins. */
export function mentionQueryAt(
  text: string,
  caret: number,
): { from: number; query: string; trigger: MentionTrigger } | null {
  const head = text.slice(0, caret);
  const at = head.lastIndexOf("@");
  const brackets = head.lastIndexOf("[[");
  if (brackets >= 0 && brackets + 1 > at) {
    const query = head.slice(brackets + 2);
    return menuQuery(query, 60) && !query.includes("]")
      ? { from: brackets, query, trigger: "[[" }
      : null;
  }
  if (at < 0 || (at > 0 && !/[\s\u00a0]/.test(head.charAt(at - 1)))) return null;
  const query = head.slice(at + 1);
  return menuQuery(query, 40) ? { from: at, query, trigger: "@" } : null;
}
