import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { useCaretListbox } from "../../hooks/useCaretListbox.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import type { Command, CommandGroup } from "./slash-commands.ts";

export function SlashMenu({
  commands,
  activeIndex,
  query = "",
  onSelect,
}: {
  commands: Command[];
  activeIndex: number;
  query?: string | undefined;
  onSelect(command: Command): void;
}) {
  const t = useNotesT();
  const listId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const normalized = query.replace(/^[/、]/, "").trim();
  const activeCommand = commands[activeIndex];
  const showMore = moreOpen || Boolean(normalized) || activeCommand?.group === "More";
  // Sections in the order the list holds them, so the arrow keys walk it as it reads.
  const groups = [...new Set(commands.map((command) => command.group))];

  useCaretListbox(listId, activeCommand ? `${listId}-${activeIndex}` : undefined);
  if (!commands.length) {
    return (
      <div className="menu slash" id={listId}>
        <div className="slash__empty">{t("No results")}</div>
      </div>
    );
  }

  const renderItem = (command: Command) => {
    const Icon = command.icon;
    const index = commands.indexOf(command);
    return (
      <button
        type="button"
        key={command.id}
        id={`${listId}-${index}`}
        tabIndex={-1}
        role="option"
        aria-selected={index === activeIndex}
        data-slash-index={index}
        data-slash-command={command.id}
        className={`menu__item ${index === activeIndex ? "is-active" : ""}`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onSelect(command)}
      >
        <span className="menu__icon">
          <Icon size={16} />
        </span>
        <span className="menu__label">{t(command.label)}</span>
        {command.hint ? <kbd className="menu__hint slash__hint">{command.hint}</kbd> : null}
      </button>
    );
  };

  const renderGroup = (group: CommandGroup) => {
    const items = commands.filter((command) => command.group === group);
    if (group === "More" && !showMore) {
      return (
        <div className="menu__section" key={group}>
          <button
            type="button"
            tabIndex={-1}
            className="menu__item"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setMoreOpen(true)}
          >
            <span className="menu__icon">
              <ChevronRight size={15} />
            </span>
            <span className="menu__label">{t("More")}</span>
          </button>
        </div>
      );
    }
    return (
      <div className="menu__section" key={group}>
        <div className="menu__section-title">{t(group)}</div>
        {items.map(renderItem)}
      </div>
    );
  };

  return (
    <div className="menu slash" id={listId} role="listbox" aria-label={t("Blocks")}>
      {groups.map(renderGroup)}
    </div>
  );
}
