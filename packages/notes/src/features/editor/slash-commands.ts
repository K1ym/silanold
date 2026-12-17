import {
  AlignLeft,
  CalendarDays,
  Columns3,
  Database,
  Expand,
  Images,
  LayoutGrid,
  LayoutList,
  ListTree,
  PenLine,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type { BlockKind, DatabaseViewKind } from "../../core/types.ts";
import type { NotesT } from "../../i18n/notes-i18n.ts";
import type { NotesAiCommand } from "./ai-writeback.ts";
import { BLOCK_DEFINITIONS, DatabaseIcon, PageIcon } from "./block-registry.tsx";

/** Basic blocks appear immediately; AI acts on the line; tables, groups,
 *  sub-pages and databases fold under More. */
export type CommandGroup = "Basic" | "AI" | "More";

const MORE_KINDS = new Set<BlockKind>(["table", "group"]);

export interface Command {
  id: string;
  /** English source text: shown through the reader's language. */
  label: string;
  /** The Markdown that writes it too, shown beside it: `[]` for a to-do. */
  hint?: string | undefined;
  icon: LucideIcon;
  group: CommandGroup;
  /** Matched in any language: English words and Chinese ones. */
  aliases: string[];
  kind?: BlockKind | undefined;
  /** `page` leaves a child page; `database-inline` draws a new database right
   *  here, opening on `view`; `database-page` makes a full-page database and
   *  leaves a link to it, which is what `/database` used to do. */
  action?: "page" | "database-inline" | "database-page" | "gallery" | undefined;
  view?: DatabaseViewKind | undefined;
  /** Handed to the host's AI with the line it was typed on. */
  ai?: NotesAiCommand | undefined;
}

const BLOCK_COMMANDS: Command[] = BLOCK_DEFINITIONS.flatMap((definition) =>
  definition.slash
    ? [
        {
          id: definition.kind,
          label: definition.label,
          icon: definition.icon,
          group: MORE_KINDS.has(definition.kind) ? ("More" as const) : ("Basic" as const),
          aliases: definition.slash.aliases,
          kind: definition.kind,
          ...(definition.shortcuts[0] ? { hint: definition.shortcuts[0] } : {}),
        },
      ]
    : [],
);

const AI_COMMANDS: Command[] = [
  {
    id: "ai-rewrite",
    label: "AI rewrite this block",
    icon: PenLine,
    group: "AI",
    aliases: ["ai", "rewrite", "rephrase", "polish", "improve", "改写", "润色", "重写"],
    ai: "rewrite",
  },
  {
    id: "ai-expand",
    label: "AI expand this block",
    icon: Expand,
    group: "AI",
    aliases: ["ai", "expand", "elaborate", "longer", "continue", "扩写", "展开", "续写"],
    ai: "expand",
  },
  {
    id: "ai-summarize",
    label: "AI summarize",
    icon: AlignLeft,
    group: "AI",
    aliases: ["ai", "summarize", "summary", "tldr", "总结", "摘要", "概括"],
    ai: "summarize",
  },
  {
    id: "ai-organize",
    label: "AI organize into key points",
    icon: ListTree,
    group: "AI",
    aliases: ["ai", "organize", "outline", "bullets", "key points", "整理", "要点", "提炼"],
    ai: "organize",
  },
];

const MORE_COMMANDS: Command[] = [
  {
    id: "sub-page",
    label: "Page",
    icon: PageIcon,
    group: "More",
    aliases: ["subpage", "child", "doc", "页面", "子页面"],
    action: "page",
  },
  {
    id: "gallery",
    label: "Gallery",
    icon: Images,
    group: "More",
    aliases: ["images", "pictures", "photos", "media", "grid", "画廊", "图片", "相册"],
    action: "gallery",
  },
  {
    id: "table-view",
    label: "Table view",
    icon: DatabaseIcon,
    group: "More",
    aliases: ["table", "database", "inline", "grid", "spreadsheet", "表格视图", "数据库"],
    action: "database-inline",
    view: "table",
  },
  {
    id: "board-view",
    label: "Board view",
    icon: Columns3,
    group: "More",
    aliases: ["board", "kanban", "status", "database", "看板", "数据库"],
    action: "database-inline",
    view: "board",
  },
  {
    id: "list-view",
    label: "List view",
    icon: LayoutList,
    group: "More",
    aliases: ["list", "rows", "列表视图"],
    action: "database-inline",
    view: "list",
  },
  {
    id: "gallery-view",
    label: "Gallery view",
    icon: LayoutGrid,
    group: "More",
    aliases: ["gallery", "cards", "grid", "画廊视图", "卡片"],
    action: "database-inline",
    view: "gallery",
  },
  {
    id: "calendar-view",
    label: "Calendar view",
    icon: CalendarDays,
    group: "More",
    aliases: ["calendar", "month", "date", "schedule", "日历", "日程"],
    action: "database-inline",
    view: "calendar",
  },
  {
    id: "database-page",
    label: "Full-page database",
    icon: Database,
    group: "More",
    aliases: ["database", "full page", "collection", "数据库", "整页数据库"],
    action: "database-page",
  },
];

const MORE_PENALTY = 2.5;
const identity: NotesT = (text) => text;

export interface SlashCommandOptions {
  /** The reader's language: its labels rank first. */
  readonly t?: NotesT | undefined;
  /** The host can run AI on a line (it renders the selection toolbar). */
  readonly ai?: boolean | undefined;
}

/** Ranks a query against a command: a prefix of the label as shown beats a
 *  prefix of its English label, then of an alias, then a substring anywhere.
 *  A short Latin query matches prefixes only — "ai" is not the "ai" in
 *  "plain". Anything else is not a match. */
function score(command: Command, query: string, t: NotesT): number {
  const shown = t(command.label).toLowerCase();
  const source = command.label.toLowerCase();
  if (shown.startsWith(query)) return 0;
  if (source.startsWith(query)) return 0.5;
  if (command.aliases.some((alias) => alias.startsWith(query))) return 1;
  if (/^[ -~]{1,2}$/.test(query)) return -1;
  if (shown.includes(query) || source.includes(query)) return 2;
  if (command.aliases.some((alias) => alias.includes(query))) return 3;
  return -1;
}

/** The commands a query finds, grouped in the order the menu draws them, so
 *  the arrow keys walk the list as it reads. */
export function slashCommands(query: string, options: SlashCommandOptions = {}): Command[] {
  const t = options.t ?? identity;
  const all = [
    ...BLOCK_COMMANDS.filter((command) => command.group === "Basic"),
    ...(options.ai ? AI_COMMANDS : []),
    ...BLOCK_COMMANDS.filter((command) => command.group === "More"),
    ...MORE_COMMANDS,
  ];
  const normalized = query
    .replace(/^[/、]/, "")
    .trim()
    .toLowerCase();
  if (!normalized) return all;
  const ranked = all
    .map((command) => ({ command, rank: score(command, normalized, t) }))
    .filter((entry) => entry.rank >= 0)
    .map((entry) =>
      entry.command.group === "More" ? { ...entry, rank: entry.rank + MORE_PENALTY } : entry,
    )
    .toSorted((left, right) => left.rank - right.rank)
    .map((entry) => entry.command);
  const groups = [...new Set(ranked.map((command) => command.group))];
  return groups.flatMap((group) => ranked.filter((command) => command.group === group));
}
