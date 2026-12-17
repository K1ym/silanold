import {
  ArrowUpRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleMinus,
  Copy,
  CornerDownRight,
  ExternalLink,
  FilePlus2,
  Images,
  Link,
  List,
  Lock,
  PencilLine,
  Smile,
  Trash2,
  Ungroup,
  UserPlus,
} from "lucide-react";
import { useState } from "react";
import { MenuDivider, MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import { imeComposing } from "../../core/keyboard.ts";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

export function PageMenu({
  anchor,
  name,
  references = 0,
  locked = false,
  onClose,
  onOpen,
  onShare,
  onRename,
  onIcon,
  onCopyLink,
  onBacklinks,
  onLock,
  onMoveTo,
  onDuplicate,
  onShow,
  onFold,
  onUnfold,
  onShowAsGallery,
  onShowAsList,
  onTurnIntoPage,
  onUngroup,
  onRemoveHere,
  onDelete,
}: {
  anchor: AnchorRect;
  name: string;
  /** Links to it from outside where it lives. */
  references?: number | undefined;
  /** Read only here, when `onLock` toggles it. */
  locked?: boolean | undefined;
  onClose(): void;
  onOpen?: (() => void) | undefined;
  onShare?: (() => void) | undefined;
  onRename?: (() => void) | undefined;
  onIcon?: (() => void) | undefined;
  onCopyLink?: (() => void) | undefined;
  onBacklinks?: (() => void) | undefined;
  onLock?: (() => void) | undefined;
  onMoveTo?: (() => void) | undefined;
  onDuplicate?: (() => void) | undefined;
  /** Folded here (its row, a link) — shown here, for everyone. */
  onShow?: (() => void) | undefined;
  /** Shown here — folded back into its row or link, or a group to its
   *  name, for everyone. */
  onFold?: (() => void) | undefined;
  /** A group folded to its name, unfolded, for everyone. */
  onUnfold?: (() => void) | undefined;
  /** A group drawn as a grid of cards, or as its lines again. */
  onShowAsGallery?: (() => void) | undefined;
  onShowAsList?: (() => void) | undefined;
  /** A group made a sub-page of the page it is in, shown where it stood. */
  onTurnIntoPage?: (() => void) | undefined;
  /** A frame come apart into loose paragraphs. */
  onUngroup?: (() => void) | undefined;
  onRemoveHere?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
}) {
  const t = useNotesT();
  const act = (action: () => void) => () => {
    onClose();
    action();
  };
  const shown = [
    onShow,
    onFold,
    onUnfold,
    onShowAsGallery,
    onShowAsList,
    onTurnIntoPage,
    onUngroup,
    onRemoveHere,
    onDelete,
  ].some(Boolean);
  return (
    <Popover
      open
      anchor={anchor}
      placement="bottom-start"
      label={t("Page")}
      group="page-menu"
      onDismiss={onClose}
    >
      <MenuList label={t("Page")} autoFocus>
        <div className="menu__section-title page-menu__name">{name}</div>
        {onOpen ? (
          <MenuItem icon={<ExternalLink size={16} />} label={t("Open")} onSelect={act(onOpen)} />
        ) : null}
        {onShare ? (
          <MenuItem icon={<UserPlus size={16} />} label={t("Share…")} onSelect={act(onShare)} />
        ) : null}
        {onRename ? (
          <MenuItem icon={<PencilLine size={16} />} label={t("Name…")} onSelect={act(onRename)} />
        ) : null}
        {onIcon ? (
          <MenuItem icon={<Smile size={16} />} label={t("Icon…")} onSelect={act(onIcon)} />
        ) : null}
        {onCopyLink ? (
          <MenuItem icon={<Link size={16} />} label={t("Copy link")} onSelect={act(onCopyLink)} />
        ) : null}
        {references && onBacklinks ? (
          <MenuItem
            icon={<ArrowUpRight size={16} />}
            label={t("Backlinks")}
            hint={String(references)}
            onSelect={act(onBacklinks)}
          />
        ) : null}
        {onLock ? (
          <MenuItem
            icon={<Lock size={16} />}
            label={t("Read only here")}
            selected={locked}
            onSelect={act(onLock)}
          />
        ) : null}
        {onMoveTo ? (
          <MenuItem
            icon={<CornerDownRight size={16} />}
            label={t("Move to…")}
            onSelect={act(onMoveTo)}
          />
        ) : null}
        {onDuplicate ? (
          <MenuItem icon={<Copy size={16} />} label={t("Duplicate")} onSelect={act(onDuplicate)} />
        ) : null}
        {shown ? <MenuDivider /> : null}
        {onShow ? (
          <MenuItem
            icon={<ChevronsUpDown size={16} />}
            label={t("Show here")}
            onSelect={act(onShow)}
          />
        ) : null}
        {onFold ? (
          <MenuItem icon={<ChevronsDownUp size={16} />} label={t("Fold")} onSelect={act(onFold)} />
        ) : null}
        {onUnfold ? (
          <MenuItem
            icon={<ChevronsUpDown size={16} />}
            label={t("Unfold")}
            onSelect={act(onUnfold)}
          />
        ) : null}
        {onShowAsGallery ? (
          <MenuItem
            icon={<Images size={16} />}
            label={t("Show as gallery")}
            onSelect={act(onShowAsGallery)}
          />
        ) : null}
        {onShowAsList ? (
          <MenuItem
            icon={<List size={16} />}
            label={t("Show as list")}
            onSelect={act(onShowAsList)}
          />
        ) : null}
        {onTurnIntoPage ? (
          <MenuItem
            icon={<FilePlus2 size={16} />}
            label={t("Turn into page")}
            onSelect={act(onTurnIntoPage)}
          />
        ) : null}
        {onUngroup ? (
          <MenuItem icon={<Ungroup size={16} />} label={t("Ungroup")} onSelect={act(onUngroup)} />
        ) : null}
        {onRemoveHere ? (
          <MenuItem
            icon={<CircleMinus size={16} />}
            label={t("Remove from this page")}
            onSelect={act(onRemoveHere)}
          />
        ) : null}
        {onDelete ? (
          <MenuItem
            icon={<Trash2 size={16} />}
            label={t("Move to trash")}
            tone="danger"
            onSelect={act(onDelete)}
          />
        ) : null}
      </MenuList>
    </Popover>
  );
}

/** Names a page, or a group. Left empty, it goes by its first line. */
export function PageNameEditor({
  anchor,
  name,
  firstLine,
  onSave,
  onClose,
}: {
  anchor: AnchorRect;
  /** The name it has now, if it has one. */
  name?: string | undefined;
  /** What it goes by without one. */
  firstLine: string;
  onSave(name: string | undefined): void;
  onClose(): void;
}) {
  const t = useNotesT();
  const [value, setValue] = useState(name ?? "");
  const save = () => {
    onSave(value.trim() || undefined);
    onClose();
  };
  return (
    <Popover
      open
      anchor={anchor}
      placement="bottom-start"
      role="dialog"
      label={t("Name this block")}
      group="page-menu"
      onDismiss={onClose}
    >
      <form
        className="link-editor"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <input
          autoFocus
          value={value}
          placeholder={firstLine}
          aria-label={t("Block name")}
          maxLength={120}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            // The Enter that picks a candidate is the input method's.
            if (event.key === "Enter" && imeComposing(event)) event.preventDefault();
          }}
        />
        <button type="submit" className="btn btn--primary">
          {t("Save")}
        </button>
      </form>
    </Popover>
  );
}
