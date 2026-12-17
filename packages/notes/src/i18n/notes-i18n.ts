import { NOTES_ZH_GROUPS } from "./zh/index.ts";

/** The two languages the notes editor speaks. Anything else reads as English. */
export type NotesLocale = "en" | "zh";
export type NotesTextVars = Readonly<Record<string, string | number>>;
/** English source text in, the reader's language out; `{name}` slots filled from `vars`. */
export type NotesT = (text: string, vars?: NotesTextVars) => string;

export function resolveNotesLocale(raw: string | null | undefined): NotesLocale {
  return raw && /^zh(?:\b|[-_])/i.test(raw.trim()) ? "zh" : "en";
}

const ZH: Readonly<Record<string, string>> = Object.assign({}, ...NOTES_ZH_GROUPS);

function fill(template: string, vars: NotesTextVars | undefined): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (slot, key: string) =>
    key in vars ? String(vars[key]) : slot,
  );
}

export function translateNotes(locale: NotesLocale, text: string, vars?: NotesTextVars): string {
  return fill(locale === "zh" ? (ZH[text] ?? text) : text, vars);
}

export function notesTranslator(locale: NotesLocale): NotesT {
  return (text, vars) => translateNotes(locale, text, vars);
}
