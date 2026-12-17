/* oxlint-disable react/static-components -- Property icons come from the stable icon registry. */
// @effect-diagnostics globalDate:off -- Browser editor events use native dates and timers.
import {
  ALargeSmall,
  ArrowUpRight,
  Calendar,
  Check,
  CircleChevronDown,
  Hash,
  ImageIcon,
  List,
  ListFilter,
  SquareCheck,
  Text as TextIcon,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import { Avatar } from "../../components/Avatar.tsx";
import { imeComposing } from "../../core/keyboard.ts";
import type { DatabaseProperty, NotePage, PropertyValue } from "../../core/types.ts";
import { useNotesLocale, useNotesT } from "../../i18n/NotesLocale.tsx";
import { shownPropertyName, shownStatusName } from "./database-labels.ts";
import {
  isCheckboxChecked,
  optionColor,
  parseNumberValue,
  STATUS_GROUPS,
  statusOf,
  statusOptions,
  valueList,
  valueText,
} from "./database-model.ts";
import { ImageProperty } from "./ImageProperty.tsx";
import { OptionSelectValue, type OptionEditing } from "./OptionSelect.tsx";
import { RelationSelectValue } from "./RelationSelect.tsx";
import { useColumnIcon } from "./property-icon-store.ts";

/* The pieces every place that shows a database value shares: the table's
   cells, the cards, and the page opened from a row. One module, so a status
   looks like itself wherever it appears. */

/** A status or select value in its option's colour — a multi-select's, one
 *  per option. A status's is a pill with a dot; a select's is Notion's
 *  rounded box. */
export function OptionTag({ property, value }: { property: DatabaseProperty; value: string }) {
  const t = useNotesT();
  const status = property.type === "status";
  return (
    <span className={`tag ${status ? "tag--status" : ""}`} data-tone={optionColor(property, value)}>
      <span className="tag__label">{status ? shownStatusName(value, t) : value}</span>
    </span>
  );
}

/** The type's own mark: what a column wears until it is given one. */
export function TypeIcon({
  type,
  size = 14,
}: {
  type: DatabaseProperty["type"];
  size?: number | undefined;
}) {
  if (type === "number") return <Hash size={size} />;
  if (type === "checkbox") return <SquareCheck size={size} />;
  if (type === "relation") return <ArrowUpRight size={size} />;
  if (type === "person") return <UserRound size={size} />;
  if (type === "date") return <Calendar size={size} />;
  if (type === "status") return <ListFilter size={size} />;
  if (type === "select") return <CircleChevronDown size={size} />;
  if (type === "multi_select") return <List size={size} />;
  if (type === "image") return <ImageIcon size={size} />;
  return <TextIcon size={size} />;
}

/** A column's mark: the one it was given, else its type's. */
export function PropertyIcon({
  property,
  size = 14,
}: {
  property: Pick<DatabaseProperty, "type" | "icon">;
  size?: number | undefined;
}) {
  const Chosen = useColumnIcon(property.icon);
  return Chosen ? <Chosen size={size} /> : <TypeIcon type={property.type} size={size} />;
}

/** The row-name column's mark — the one it was given, else Notion's "Aa",
 *  so it never reads as one more Text column. */
export function TitleIcon({
  icon,
  size = 14,
}: {
  icon?: string | undefined;
  size?: number | undefined;
}) {
  const Chosen = useColumnIcon(icon);
  return Chosen ? <Chosen size={size} /> : <ALargeSmall size={size} />;
}

export const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/** The locale dates are written in: Chinese in a Chinese editor, else the
 *  platform's own, as before. */
export function useDayLocale(): string | undefined {
  return useNotesLocale() === "zh" ? "zh-CN" : undefined;
}

/** "Sep 20", or "Sep 20, 2025" outside this year. A value that is not a date
 *  is shown exactly as it was typed rather than hidden. */
export function formatDay(value: string, locale?: string): string {
  if (!ISO_DAY.test(value)) return value;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) return value;
  const date = new Date(year, month - 1, day);
  const sameYear = year === new Date().getFullYear();
  return new Intl.DateTimeFormat(
    locale,
    sameYear
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" },
  ).format(date);
}

const BULLET = "• ";

/** A Text value as it is shown: a line it stores as Markdown's `- ` wears a
 *  bullet, as Airtable's long text does. The two marks are the same length,
 *  so a caret stands at the same place in either. */
export function shownText(value: string): string {
  return value.replace(/^- /gm, BULLET);
}

function storedText(shown: string): string {
  return shown.replace(/^• /gm, "- ");
}

function TextValue({
  property,
  value,
  onChange,
  readOnly,
  wrap,
}: {
  property: DatabaseProperty;
  value: string;
  onChange(next: string): void;
  readOnly: boolean;
  wrap: boolean;
}) {
  const t = useNotesT();
  const shown = shownText(value);
  // The field is given its words here, caret and all, so React finds them
  // already there and does not put the caret at their end.
  const edit = (field: HTMLTextAreaElement, next: string, start: number, end = start) => {
    if (field.value !== next) {
      field.value = next;
      field.setSelectionRange(start, end);
    }
    onChange(storedText(next));
  };
  return (
    <span className={`db__text ${wrap ? "" : "is-one-line"}`} data-value={shown}>
      <textarea
        className="db__cell db__cell--text"
        rows={1}
        value={shown}
        aria-label={shownPropertyName(property, t)}
        data-history-field={`property:${property.id}`}
        placeholder={t("Empty")}
        readOnly={readOnly}
        onChange={(event) => {
          const field = event.currentTarget;
          edit(field, shownText(field.value), field.selectionStart, field.selectionEnd);
        }}
        onKeyDown={(event) => {
          if (imeComposing(event) || event.shiftKey) return;
          const field = event.currentTarget;
          const { selectionStart: start, selectionEnd: end, value: text } = field;
          const lineStart = text.lastIndexOf("\n", start - 1) + 1;
          const onBullet = !readOnly && text.startsWith(BULLET, lineStart);
          if (event.key === "Backspace") {
            if (!onBullet || start !== end || start !== lineStart + BULLET.length) return;
            event.preventDefault();
            edit(field, text.slice(0, lineStart) + text.slice(start), lineStart);
            return;
          }
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (!onBullet) {
            field.blur();
            return;
          }
          const lineEnd = text.indexOf("\n", start);
          const emptyBullet =
            start === end && text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd) === BULLET;
          if (!emptyBullet) {
            const next = `${text.slice(0, start)}\n${BULLET}${text.slice(end)}`;
            edit(field, next, start + 1 + BULLET.length);
          } else if (lineEnd === -1 && lineStart > 0) {
            edit(field, text.slice(0, lineStart - 1), lineStart - 1);
            field.blur();
          } else {
            edit(
              field,
              text.slice(0, lineStart) + text.slice(lineStart + BULLET.length),
              lineStart,
            );
          }
        }}
      />
    </span>
  );
}

function NumberValue({
  property,
  value,
  readOnly,
  onChange,
}: {
  property: DatabaseProperty;
  value: string;
  readOnly: boolean;
  onChange(next: string): void;
}) {
  const t = useNotesT();
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setDraft("");
      onChange("");
      return;
    }
    const parsed = parseNumberValue(trimmed);
    if (parsed !== null) {
      const normalized = String(parsed);
      setDraft(normalized);
      onChange(normalized);
    } else {
      setDraft(value);
    }
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      className="db__cell db__cell--number"
      value={focused ? draft : value}
      aria-label={shownPropertyName(property, t)}
      data-history-field={`property:${property.id}`}
      placeholder={t("Empty")}
      readOnly={readOnly}
      onFocus={() => {
        setDraft(value);
        setFocused(true);
      }}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        if (next.trim() === "") {
          onChange("");
        } else {
          const parsed = parseNumberValue(next);
          if (parsed !== null) onChange(String(parsed));
        }
      }}
      onBlur={() => {
        setFocused(false);
        if (!readOnly) commit(draft);
      }}
      onKeyDown={(event) => {
        if (imeComposing(event)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export function PropertyEditor({
  property,
  value,
  onChange,
  readOnly = false,
  row,
  wrap = true,
  cell = false,
  onCreateOption,
  onRecolorOption,
}: OptionEditing & {
  property: DatabaseProperty;
  /** What the row holds, as stored: each type reads it its own way. */
  value: PropertyValue | undefined;
  onChange(next: PropertyValue): void;
  readOnly?: boolean | undefined;
  /** The row the value is on: an Image property reads and writes its
   *  pictures there, not through `value`. */
  row?: NotePage | undefined;
  /** A Text value's words wrap onto more lines (a page's properties, and a
   *  table column that wraps) or keep to one (a column set not to). */
  wrap?: boolean | undefined;
  /** In a table's cell rather than a page's properties. */
  cell?: boolean | undefined;
}) {
  const t = useNotesT();
  if (property.type === "image") {
    return row ? (
      <ImageProperty row={row} property={property} readOnly={readOnly} cell={cell} />
    ) : null;
  }
  if (property.type === "checkbox") {
    const checked = isCheckboxChecked(value);
    return (
      <div className="db__cell db__cell--checkbox">
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={shownPropertyName(property, t)}
          data-history-field={`property:${property.id}`}
          disabled={readOnly}
          className={`checkbox db__checkbox ${checked ? "is-checked" : ""}`}
          onClick={() => {
            if (!readOnly) onChange(checked ? "" : "true");
          }}
        >
          {checked ? <Check size={12} /> : null}
        </button>
      </div>
    );
  }
  if (property.type === "relation") {
    return (
      <RelationSelectValue
        property={property}
        value={valueList(value)}
        rowId={row?.id}
        readOnly={readOnly}
        onChange={onChange}
      />
    );
  }
  if (property.type === "number") {
    return (
      <NumberValue
        property={property}
        value={valueText(value, "number")}
        readOnly={readOnly}
        onChange={onChange}
      />
    );
  }
  if (property.type === "multi_select" || property.type === "select") {
    // A select starts genuinely empty, the way an unset Notion property does.
    const multi = property.type === "multi_select";
    return (
      <OptionSelectValue
        property={property}
        value={multi ? valueList(value) : valueList(valueText(value, property.type))}
        readOnly={readOnly}
        onChange={(next) => onChange(multi ? next : (next[0] ?? ""))}
        onCreateOption={onCreateOption}
        onRecolorOption={onRecolorOption}
      />
    );
  }
  return (
    <WordsEditor
      property={property}
      value={valueText(value, property.type)}
      onChange={onChange}
      readOnly={readOnly}
      wrap={wrap}
    />
  );
}

/** Every editor of a value held as words: a status's, a person's, a
 *  date's and Text's. */
function WordsEditor({
  property,
  value,
  onChange,
  readOnly,
  wrap,
}: {
  property: DatabaseProperty;
  value: string;
  onChange(next: string): void;
  readOnly: boolean;
  wrap: boolean;
}) {
  const t = useNotesT();
  if (property.type === "status") {
    // A status always reads as one of its options — unset, its default —
    // because the board groups by it. The platform's own picker lists them
    // under their groups, as Notion's does.
    const current = statusOf(property, value).name;
    const options = statusOptions(property);
    return (
      <span className="db__cell db__cell--select">
        <OptionTag property={property} value={current} />
        <select
          aria-label={shownPropertyName(property, t)}
          data-history-field={`property:${property.id}`}
          value={current}
          disabled={readOnly}
          onChange={(event) => onChange(event.target.value)}
          className="db__cell-select-input"
        >
          {STATUS_GROUPS.map(({ group, label }) => {
            const inGroup = options.filter((option) => option.group === group);
            return inGroup.length ? (
              <optgroup key={group} label={t(label)}>
                {inGroup.map((option) => (
                  <option key={option.id} value={option.name}>
                    {shownStatusName(option.name, t)}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </select>
      </span>
    );
  }
  if (property.type === "person") {
    return (
      <label className="db__person">
        {value ? <Avatar name={value} size={20} /> : null}
        <input
          value={value}
          aria-label={shownPropertyName(property, t)}
          data-history-field={`property:${property.id}`}
          placeholder={t("Empty")}
          readOnly={readOnly}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
    );
  }
  if (property.type === "date") {
    // An unset native date field cannot display its own placeholder.
    const set = ISO_DAY.test(value);
    return (
      <span className={`db__date ${set ? "" : "is-empty"}`}>
        <input
          type="date"
          className="db__cell db__cell--date"
          value={set ? value.slice(0, 10) : ""}
          readOnly={readOnly}
          aria-label={shownPropertyName(property, t)}
          data-history-field={`property:${property.id}`}
          onChange={(event) => onChange(event.target.value)}
          onBlur={(event) => {
            if (event.currentTarget.validity.badInput) event.currentTarget.value = "";
          }}
        />
      </span>
    );
  }
  return (
    <TextValue
      property={property}
      value={value}
      readOnly={readOnly}
      wrap={wrap}
      onChange={onChange}
    />
  );
}
