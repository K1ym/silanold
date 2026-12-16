/**
 * Keeps the reply trace in plain language: tool error codes become a small set of human
 * kinds, internal ids and hostnames never reach the UI, and model-written thought headings
 * are only shown when they match the reader's language.
 */

export type SilanToolErrorKind =
  | "conflict"
  | "notFound"
  | "denied"
  | "timeout"
  | "unavailable"
  | "limit"
  | "invalid"
  | "generic";

export function classifySilanToolError(code: string | undefined): SilanToolErrorKind {
  const lower = (code ?? "").toLowerCase();
  if (!lower) return "generic";
  if (/conflict|rebase|stale/u.test(lower)) return "conflict";
  if (/notfound|unknown|missing/u.test(lower)) return "notFound";
  if (/denied|forbidden|required|unconfirmed|crossspace/u.test(lower)) return "denied";
  if (/timeout|timed ?out/u.test(lower)) return "timeout";
  if (/unavailable|nomounted|noactive|ambiguous/u.test(lower)) return "unavailable";
  if (/limit|repeated|toolarge/u.test(lower)) return "limit";
  if (/invalid/u.test(lower)) return "invalid";
  return "generic";
}

const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const PREFIXED_ID_PATTERN =
  /\b(?:mem|conv|work|space|note|bot|run|msg)-[0-9a-f][0-9a-f-]{6,}[0-9a-f]\b/giu;
const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s)'"]+/giu;
const UNIX_PATH_PATTERN =
  /(?<![\w./~-])\/(?:home|Users|var|tmp|opt|etc|private|root|mnt|srv|usr)(?:\/[^\s'"`)\]]*)?/gu;
const WINDOWS_PATH_PATTERN = /\b[a-z]:\\[^\s'"`)\]]*/giu;
const HOST_PORT_PATTERN =
  /\b(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d{2,5})\b/giu;
const INTERNAL_HOST_PATTERN =
  /\b(?:ip-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}(?:\.[a-z0-9-]+)*|(?:[a-z0-9-]+\.)+(?:internal|local|localdomain)|localhost)\b/giu;
const IPV4_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}\b/gu;

/**
 * Strips internal ids (raw or `mem-`/`conv-`… prefixed), URLs, machine-local paths,
 * internal hostnames, and IP addresses from user-facing text.
 */
export function redactSilanInternalText(text: string): string {
  return text
    .replace(URL_PATTERN, "")
    .replace(UNIX_PATH_PATTERN, "")
    .replace(WINDOWS_PATH_PATTERN, "")
    .replace(HOST_PORT_PATTERN, "")
    .replace(INTERNAL_HOST_PATTERN, "")
    .replace(IPV4_PATTERN, "")
    .replace(PREFIXED_ID_PATTERN, "")
    .replace(UUID_PATTERN, "")
    .replace(/(['"`])\s*\1/gu, "")
    .replace(/\s*·\s*(?=·|$)/gu, "")
    .replace(/^\s*·\s*/u, "")
    .replace(/\s{2,}/gu, " ")
    .trim();
}

const CJK_PATTERN = /[\u3400-\u9fff\uf900-\ufaff]/u;
const LATIN_WORD_PATTERN = /[A-Za-z]{3,}/u;

/**
 * Model thought headings are written in whatever language the model reasons in. In Chinese
 * mode an English-only heading would be the only English on screen, so it is skipped.
 */
export function isSilanThoughtHeadingReadable(text: string, locale: string): boolean {
  if (!locale.toLowerCase().startsWith("zh")) return true;
  return CJK_PATTERN.test(text) || !LATIN_WORD_PATTERN.test(text);
}
