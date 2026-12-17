import {
  Group,
  Code2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Minus,
  Quote,
  SquareCheck,
  Table,
  Table2,
  Text as TextIcon,
  MessageSquareQuote,
  Paperclip,
  type LucideIcon,
} from "lucide-react";
import type { ElementType, ReactNode } from "react";
import { BLOCK_SHORTCUTS } from "../../core/block-shortcuts.ts";
import type { BlockKind, NotePage } from "../../core/types.ts";

export interface BlockDefinition {
  kind: BlockKind;
  label: string;
  icon: LucideIcon;
  /** Its words can be typed in: drawn as `tag`, `placeholder` inside it
   *  while empty, and Enter at its end starts a `continueAs`. */
  editable: boolean;
  tag?: ElementType | undefined;
  continueAs?: BlockKind | undefined;
  /** Shown inside an empty block. Notion prints it only for the focused block,
   *  except on a page's single empty paragraph. */
  placeholder?: string | undefined;
  shortcuts: readonly string[];
  canHaveChildren: boolean;
  slash?: { aliases: string[] } | undefined;
}

export const BLOCK_DEFINITIONS: readonly BlockDefinition[] = [
  {
    kind: "text",
    label: "Text",
    icon: TextIcon,
    tag: "div",
    editable: true,
    continueAs: "text",
    shortcuts: BLOCK_SHORTCUTS.text ?? [],
    canHaveChildren: true,
    placeholder: "Write something, or press ‘/’ for commands",
    slash: { aliases: ["paragraph", "plain", "body", "文本", "正文", "段落"] },
  },
  {
    kind: "heading1",
    label: "Heading 1",
    icon: Heading1,
    tag: "h1",
    editable: true,
    continueAs: "text",
    shortcuts: BLOCK_SHORTCUTS.heading1 ?? [],
    canHaveChildren: true,
    placeholder: "Heading 1",
    slash: { aliases: ["h1", "title", "large heading", "标题", "一级标题", "大标题"] },
  },
  {
    kind: "heading2",
    label: "Heading 2",
    icon: Heading2,
    tag: "h2",
    editable: true,
    continueAs: "text",
    shortcuts: BLOCK_SHORTCUTS.heading2 ?? [],
    canHaveChildren: true,
    placeholder: "Heading 2",
    slash: { aliases: ["h2", "section", "medium heading", "标题", "二级标题"] },
  },
  {
    kind: "heading3",
    label: "Heading 3",
    icon: Heading3,
    tag: "h3",
    editable: true,
    continueAs: "text",
    shortcuts: BLOCK_SHORTCUTS.heading3 ?? [],
    canHaveChildren: true,
    placeholder: "Heading 3",
    slash: { aliases: ["h3", "subheading", "small heading", "标题", "三级标题", "小标题"] },
  },
  {
    kind: "todo",
    label: "To-do list",
    icon: SquareCheck,
    tag: "div",
    editable: true,
    continueAs: "todo",
    shortcuts: BLOCK_SHORTCUTS.todo ?? [],
    canHaveChildren: true,
    placeholder: "To-do",
    slash: { aliases: ["checkbox", "task", "todo", "待办", "任务", "清单"] },
  },
  {
    kind: "bullet",
    label: "Bulleted list",
    icon: List,
    tag: "div",
    editable: true,
    continueAs: "bullet",
    shortcuts: BLOCK_SHORTCUTS.bullet ?? [],
    canHaveChildren: true,
    placeholder: "List",
    slash: { aliases: ["list", "ul", "unordered", "列表", "无序列表", "项目符号"] },
  },
  {
    kind: "numbered",
    label: "Numbered list",
    icon: ListOrdered,
    tag: "div",
    editable: true,
    continueAs: "numbered",
    shortcuts: BLOCK_SHORTCUTS.numbered ?? [],
    canHaveChildren: true,
    placeholder: "List",
    slash: { aliases: ["ol", "ordered", "numbers", "列表", "有序列表", "编号"] },
  },
  {
    kind: "quote",
    label: "Quote",
    icon: Quote,
    tag: "blockquote",
    editable: true,
    continueAs: "text",
    shortcuts: BLOCK_SHORTCUTS.quote ?? [],
    canHaveChildren: true,
    placeholder: "Empty quote",
    slash: { aliases: ["blockquote", "cite", "引用"] },
  },
  {
    kind: "callout",
    label: "Callout",
    icon: MessageSquareQuote,
    tag: "div",
    editable: true,
    continueAs: "text",
    shortcuts: BLOCK_SHORTCUTS.callout ?? [],
    canHaveChildren: true,
    placeholder: "Callout",
    slash: { aliases: ["note", "info", "aside", "提示", "标注", "提醒"] },
  },
  {
    kind: "code",
    label: "Code",
    icon: Code2,
    tag: "pre",
    editable: true,
    continueAs: "text",
    shortcuts: BLOCK_SHORTCUTS.code ?? [],
    canHaveChildren: false,
    placeholder: "Code",
    slash: { aliases: ["snippet", "pre", "fence", "代码", "代码块"] },
  },
  {
    kind: "file",
    label: "File",
    icon: Paperclip,
    tag: "div",
    editable: true,
    continueAs: "text",
    shortcuts: BLOCK_SHORTCUTS.file ?? [],
    canHaveChildren: false,
    placeholder: "Write a caption…",
  },
  {
    // A group renders around its paragraphs and has no editable line of its own.
    kind: "group",
    label: "Group",
    icon: Group,
    editable: false,
    shortcuts: BLOCK_SHORTCUTS.group ?? [],
    canHaveChildren: true,
    slash: { aliases: ["block", "section", "thought", "分组", "组"] },
  },
  {
    // A sub-page shown in place, as the editor draws it (composite.ts): a
    // frame, as a group is, around the page's own paragraphs.
    kind: "page",
    label: "Page",
    icon: FileText,
    editable: false,
    shortcuts: BLOCK_SHORTCUTS.page ?? [],
    canHaveChildren: true,
  },
  {
    // Notion's simple table: a grid of cells in the page, drawn and edited by
    // `SimpleTable` — not a database ("Table view" is one of those).
    kind: "table",
    label: "Table",
    icon: Table,
    editable: false,
    shortcuts: BLOCK_SHORTCUTS.table ?? [],
    canHaveChildren: false,
    slash: {
      aliases: ["simple table", "grid", "cells", "rows", "columns", "spreadsheet", "表格"],
    },
  },
  {
    kind: "divider",
    label: "Divider",
    icon: Minus,
    editable: false,
    shortcuts: BLOCK_SHORTCUTS.divider ?? [],
    canHaveChildren: false,
    slash: { aliases: ["hr", "rule", "line", "separator", "分割线", "分隔线"] },
  },
] as const;

const DEFINITIONS_BY_KIND = new Map(
  BLOCK_DEFINITIONS.map((definition) => [definition.kind, definition]),
);

export function blockDefinition(kind: BlockKind): BlockDefinition {
  return DEFINITIONS_BY_KIND.get(kind) ?? BLOCK_DEFINITIONS[0]!;
}

export { Table2 as DatabaseIcon, FileText as PageIcon, Group as GroupIcon };

/** How a page is marked wherever it is named — its row, its link, a menu:
 *  the emoji it was given, or its glyph, a database's being its table. A
 *  block is marked as a page is. */
export function pageGlyph(page: Pick<NotePage, "icon" | "kind"> | undefined, size = 16): ReactNode {
  if (page?.icon) return page.icon;
  return page?.kind === "database" ? <Table2 size={size} /> : <FileText size={size} />;
}
