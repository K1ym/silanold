import { ZH_BLOCKS } from "./blocks.ts";
import { ZH_DATABASE } from "./database.ts";
import { ZH_EDITOR } from "./editor.ts";
import { ZH_MENUS } from "./menus.ts";

/** Each part of the editor keeps its own catalog; a shared English text must
 *  read the same in every catalog that holds it (notes-i18n.test.ts). */
export const NOTES_ZH_GROUPS: readonly Readonly<Record<string, string>>[] = [
  ZH_EDITOR,
  ZH_MENUS,
  ZH_BLOCKS,
  ZH_DATABASE,
];
