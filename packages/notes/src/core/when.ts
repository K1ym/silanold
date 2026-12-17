// @effect-diagnostics globalDate:off -- Notes uses synchronous JavaScript calendar and timestamp operations.
import type { NotesLocale } from "../i18n/notes-i18n.ts";

/** Chinese readers get Chinese dates; anyone else keeps the browser's own. */
const intlLocale = (locale?: NotesLocale) => (locale === "zh" ? "zh-CN" : undefined);

/** A moment's time of day, in the reader's own clock: "11:44 AM". */
export function clockTime(value: string, locale?: NotesLocale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

/** A moment's day as Notion names it: Today, Yesterday (English keys the
 *  caller translates), or the date. */
export function dayName(value: string, locale?: NotesLocale): string {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat(intlLocale(locale), { month: "long", day: "numeric" }).format(
    date,
  );
}
