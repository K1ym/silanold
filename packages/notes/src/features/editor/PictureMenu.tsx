import { Copy, Download } from "lucide-react";
import { MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

/** A picture's right-click menu: its bytes, copied or saved. A click opens
 *  it whole. */
export function PictureMenu({
  anchor,
  onCopy,
  onDownload,
  onClose,
}: {
  anchor: AnchorRect;
  onCopy(): void;
  onDownload(): void;
  onClose(): void;
}) {
  const t = useNotesT();
  return (
    <Popover open anchor={anchor} placement="bottom-start" label={t("Image")} onDismiss={onClose}>
      <MenuList label={t("Image")} autoFocus>
        <MenuItem
          icon={<Copy size={16} />}
          label={t("Copy image")}
          onSelect={() => {
            onClose();
            onCopy();
          }}
        />
        <MenuItem
          icon={<Download size={16} />}
          label={t("Download")}
          onSelect={() => {
            onClose();
            onDownload();
          }}
        />
      </MenuList>
    </Popover>
  );
}
