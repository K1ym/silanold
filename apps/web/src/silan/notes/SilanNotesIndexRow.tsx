import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import type { EnvironmentId } from "@t3tools/contracts";
import { pagePatchWrites } from "@t3tools/notes/model/actions";
import { T, useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";

import { PierreEntryIcon } from "../../components/chat/PierreEntryIcon";
import { Button, InlineButton } from "../../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { useTheme } from "../../hooks/useTheme";
import { hasSpecificPierreIconForFileName } from "../../pierre-icons";
import { resolveSpaceNoteIconPath } from "../spaces/silanSpaces.logic";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { isNotePinned, SILAN_NOTE_PINNED_PROP, withNotePropertyPatch } from "./silanNotes.logic";
import { runSilanNoteSoftLifecycleAction } from "./silanNotesGuards";
import { requestSilanNoteTitleFocus } from "./silanNotesStorage";
import type { SilanNotesIndexRow } from "./silanNotesIndex.logic";
import type { SilanNotesSpaceDescriptor } from "./silanNotes.logic";

export function SilanNotesIndexRowView({
  row,
  editor,
  environmentId,
  canWrite,
  spaceDescriptor,
  spaces,
  untitledLabel,
  unassignedLabel,
  timestamp,
  onOpen,
  onRequestPermanentDelete,
}: {
  readonly row: SilanNotesIndexRow;
  readonly editor: SilanNotesEditor;
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
  readonly spaceDescriptor: SilanNotesSpaceDescriptor | undefined;
  readonly spaces: readonly SilanNotesSpaceDescriptor[];
  readonly untitledLabel: string;
  readonly unassignedLabel: string;
  readonly timestamp: string;
  readonly onOpen: (id: SilanWorkObjectId) => void;
  readonly onRequestPermanentDelete: (id: SilanWorkObjectId) => void;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const iconPath = resolveSpaceNoteIconPath(row.title, row.kind, hasSpecificPierreIconForFileName);

  const togglePin = () => {
    if (!canWrite) return;
    const page = editor.getState().pages[row.id];
    if (!page) return;
    const nextPinned = !isNotePinned(page);
    editor.commit(
      pagePatchWrites(
        editor.getState(),
        row.id,
        {
          ...(nextPinned && page.parent_id ? { parent_id: null } : {}),
          properties: withNotePropertyPatch(page.properties, {
            [SILAN_NOTE_PINNED_PROP]: nextPinned ? "true" : null,
          }),
        },
        { id: environmentId, name: environmentId },
      ),
    );
  };

  const softLifecycle = (action: "archive" | "trash") =>
    void runSilanNoteSoftLifecycleAction({
      editor,
      action,
      ids: [row.id],
      untitledLabel,
    });

  const overflowMenu = (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt("More options for {title}", { title: row.title })}
          />
        }
      >
        <EllipsisIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem disabled={!canWrite} onClick={togglePin}>
          {row.pinned ? <T>Unpin</T> : <T>Pin</T>}
        </MenuItem>
        <MenuItem
          disabled={!canWrite}
          onClick={() => {
            requestSilanNoteTitleFocus(row.id);
            onOpen(row.id);
          }}
        >
          <T>Rename</T>
        </MenuItem>
        <MenuItem
          disabled={!canWrite}
          onClick={() => void editor.setPageReadOnly(row.id, !row.readOnly)}
        >
          {row.readOnly ? <T>Unlock note</T> : <T>Lock as read-only</T>}
        </MenuItem>
        <MenuItem disabled={!canWrite} onClick={() => softLifecycle("archive")}>
          <T>Archive</T>
        </MenuItem>
        <MenuSeparator />
        <MenuItem variant="destructive" disabled={!canWrite} onClick={() => softLifecycle("trash")}>
          <T>Delete</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );

  const inlineDesktopActions =
    row.lifecycle === "active" ? (
      <>
        <InlineButton tone="default" disabled={!canWrite} onClick={togglePin}>
          {row.pinned ? <T>Unpin</T> : <T>Pin</T>}
        </InlineButton>
        {spaces.length > 0 ? (
          <Menu>
            <MenuTrigger render={<InlineButton tone="default" disabled={!canWrite} />}>
              <T>Move to…</T>
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Spaces</T>
                </MenuGroupLabel>
                {spaces.map((space) => (
                  <MenuItem
                    key={space.id}
                    onClick={() => void editor.movePagesToSpace([row.id], space.id)}
                  >
                    <SilanSpaceSeal space={space} size="xs" />
                    <span className="truncate">{space.title}</span>
                  </MenuItem>
                ))}
              </MenuGroup>
              <MenuSeparator />
              <MenuItem onClick={() => void editor.movePagesToSpace([row.id], null)}>
                <span className="truncate">{unassignedLabel}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
        <InlineButton tone="default" disabled={!canWrite} onClick={() => softLifecycle("archive")}>
          <T>Archive</T>
        </InlineButton>
      </>
    ) : null;

  const lifecycleActions =
    row.lifecycle === "trashed" ? (
      <>
        <InlineButton
          tone="default"
          disabled={!canWrite}
          onClick={() => void editor.restorePages([row.id])}
        >
          <T>Restore</T>
        </InlineButton>
        <InlineButton
          tone="destructive"
          disabled={!canWrite}
          onClick={() => onRequestPermanentDelete(row.id)}
        >
          <T>Delete permanently</T>
        </InlineButton>
      </>
    ) : row.lifecycle === "archived" ? (
      <>
        <InlineButton
          tone="default"
          disabled={!canWrite}
          onClick={() => void editor.restorePages([row.id])}
        >
          <T>Restore</T>
        </InlineButton>
        <InlineButton tone="default" disabled={!canWrite} onClick={() => softLifecycle("trash")}>
          <T>Move to trash</T>
        </InlineButton>
      </>
    ) : null;

  return (
    <div
      data-silan-note-index-row=""
      data-note-id={row.id}
      className="group border-b border-border/60"
    >
      <div className="-mx-2 flex items-center gap-2 rounded-lg px-2 transition-colors group-focus-within:bg-silan-row group-hover:bg-silan-row">
        <button
          type="button"
          onClick={() => onOpen(row.id)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2.5 text-start outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {row.icon ? (
            <span aria-hidden="true" className="shrink-0 text-sm leading-4">
              {row.icon}
            </span>
          ) : (
            <PierreEntryIcon
              pathValue={iconPath}
              kind="file"
              theme={resolvedTheme}
              className="size-4 shrink-0"
            />
          )}
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            {row.parentTitle ? (
              <span className="max-w-32 shrink-0 truncate text-xs font-normal text-muted-foreground">
                {row.parentTitle}
                <span aria-hidden="true" className="ms-1 text-muted-foreground/60">
                  /
                </span>
              </span>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {row.title}
            </span>
          </span>
          {row.kind === "database" ? (
            <span className="shrink-0 rounded-md bg-silan-mist px-1.5 py-0.5 text-2xs text-muted-foreground tabular-nums">
              {row.subpageCount > 0
                ? row.subpageCount === 1
                  ? gt("Database · 1 row", { $context: "silan notes index database badge" })
                  : gt("Database · {count} rows", {
                      count: row.subpageCount,
                      $context: "silan notes index database badge",
                    })
                : gt("Database", { $context: "silan notes index database badge" })}
            </span>
          ) : row.subpageCount > 0 ? (
            <span className="shrink-0 rounded-md bg-silan-mist px-1.5 py-0.5 text-2xs text-muted-foreground tabular-nums">
              {row.subpageCount === 1
                ? gt("1 subpage", { $context: "silan notes index subpage badge" })
                : gt("{count} subpages", {
                    count: row.subpageCount,
                    $context: "silan notes index subpage badge",
                  })}
            </span>
          ) : null}
        </button>
        <span className="hidden shrink-0 items-center gap-1.5 rounded-md bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground min-[440px]:inline-flex">
          {spaceDescriptor ? (
            <>
              <SilanSpaceSeal space={spaceDescriptor} size="xs" />
              <span className="max-w-24 truncate sm:max-w-28">{spaceDescriptor.title}</span>
            </>
          ) : (
            <T>Unassigned</T>
          )}
        </span>
        {row.lifecycle === "active" ? (
          <>
            <span
              data-silan-mono=""
              className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums sm:group-focus-within:hidden sm:group-hover:hidden sm:group-has-data-popup-open:hidden"
            >
              {timestamp}
            </span>
            <span className="hidden shrink-0 items-center gap-1 sm:group-focus-within:inline-flex sm:group-hover:inline-flex sm:group-has-data-popup-open:inline-flex">
              {inlineDesktopActions}
            </span>
            <span className="inline-flex shrink-0 items-center sm:hidden sm:group-focus-within:inline-flex sm:group-hover:inline-flex sm:group-has-data-popup-open:inline-flex pointer-coarse:inline-flex">
              {overflowMenu}
            </span>
          </>
        ) : (
          <>
            <span
              data-silan-mono=""
              className="hidden shrink-0 text-xs font-normal text-muted-foreground tabular-nums sm:inline sm:group-focus-within:hidden sm:group-hover:hidden"
            >
              {timestamp}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 sm:hidden sm:group-focus-within:inline-flex sm:group-hover:inline-flex pointer-coarse:inline-flex">
              {lifecycleActions}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
