import { MenuItem, MenuList } from "../../components/Menu.tsx";
import { COLOR_NAMES } from "../../../schema.ts";
import { capitalized } from "../../core/title.ts";
import type { ContentColor } from "../../core/types.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

/** Notion's "A" swatch: the letter in a text colour, or on a background. */
export function Swatch({ color }: { color?: ContentColor | "background" | undefined }) {
  return (
    <span
      className="swatch"
      data-color={color === "background" ? undefined : color}
      data-kind={color === "background" || color?.endsWith("_background") ? "background" : "text"}
      aria-hidden="true"
    >
      A
    </span>
  );
}

/** The colours Notion offers a block or a stretch of text: nine text colours
 *  and nine backgrounds, each with a way back to none. `autoFocus` is off for
 *  a menu that hangs off a text selection, which must keep its selection. */
export function ColorMenu({
  current,
  autoFocus = true,
  onPick,
}: {
  current?: ContentColor | undefined;
  autoFocus?: boolean | undefined;
  onPick(color: ContentColor | undefined): void;
}) {
  const t = useNotesT();
  return (
    <MenuList label={t("Color")} autoFocus={autoFocus}>
      <div className="menu__section-title">{t("Text color")}</div>
      <MenuItem
        icon={<Swatch />}
        label={t("Default")}
        selected={!current}
        onSelect={() => onPick(undefined)}
      />
      {COLOR_NAMES.map((name) => (
        <MenuItem
          key={name}
          icon={<Swatch color={name} />}
          label={t(capitalized(name))}
          selected={current === name}
          onSelect={() => onPick(name)}
        />
      ))}
      <div className="menu__section-title">{t("Background color")}</div>
      <MenuItem
        icon={<Swatch color="background" />}
        label={t("Default background")}
        onSelect={() => onPick(undefined)}
      />
      {COLOR_NAMES.map((name) => (
        <MenuItem
          key={`${name}_background`}
          icon={<Swatch color={`${name}_background`} />}
          label={t("{color} background", { color: t(capitalized(name)) })}
          selected={current === `${name}_background`}
          onSelect={() => onPick(`${name}_background`)}
        />
      ))}
    </MenuList>
  );
}
