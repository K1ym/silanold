import { VIEW_KINDS } from "../../../schema.ts";
import type {
  DatabaseConfig,
  DatabaseProperty,
  DatabaseView,
  DatabaseViewKind,
} from "../../core/types.ts";
import type { NotesT } from "../../i18n/notes-i18n.ts";
import {
  DEFAULT_STATUS_OPTIONS,
  PROPERTY_LABELS,
  propertyName,
  titleName,
  viewKindLabel,
} from "./database-model.ts";

/* Names stay stored in English; these read them out in the reader's language
 * only while they are still the ones the database gave on its own. */

const GIVEN_NAMES: ReadonlySet<string> = new Set([
  ...Object.values(PROPERTY_LABELS),
  ...VIEW_KINDS.map(viewKindLabel),
  "Name",
]);

const DEFAULT_STATUS_NAMES: ReadonlySet<string> = new Set(
  DEFAULT_STATUS_OPTIONS.map((option) => option.name),
);

/** A stored name, translated if the database gave it ("Date", "Date 2"). */
export function shownName(name: string, t: NotesT): string {
  const match = /^(.+?)(?: (\d+))?$/.exec(name);
  const base = match?.[1];
  if (!match || !base || !GIVEN_NAMES.has(base)) return name;
  return match[2] ? `${t(base)} ${match[2]}` : t(base);
}

export function shownPropertyName(
  property: Pick<DatabaseProperty, "name" | "type">,
  t: NotesT,
): string {
  return shownName(propertyName(property), t);
}

export function shownTitleName(config: Pick<DatabaseConfig, "title_name">, t: NotesT): string {
  return shownName(titleName(config), t);
}

export function shownViewKind(kind: DatabaseViewKind, t: NotesT): string {
  return t(viewKindLabel(kind));
}

export function shownViewName(view: Pick<DatabaseView, "name" | "kind">, t: NotesT): string {
  return shownName(view.name || viewKindLabel(view.kind), t);
}

/** A status's name; only Notion's three defaults are translated. */
export function shownStatusName(name: string, t: NotesT): string {
  return DEFAULT_STATUS_NAMES.has(name) ? t(name) : name;
}
