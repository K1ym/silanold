import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanNoteHistoryEntry, SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { NotePage } from "@t3tools/notes/core/types";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, ClockIcon, EllipsisIcon, PanelRightIcon } from "lucide-react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import {
  buildNoteBreadcrumbSegments,
  isNotePinned,
  type SilanNotesSpaceDescriptor,
} from "../../silan/notes/silanNotes.logic";
import { silanEnvironmentSearch } from "../../silan/shell/silanSearch";
import { SilanSpaceSeal } from "../../silan/spaces/SilanSpaceSeal";
import { Button, InlineButton } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatShortSilanMonthDay } from "./SilanConversation.logic";

export function NotesMainTopBar({
  explicitEnvironmentId,
  pageId,
  page,
  pageSummary,
  pages,
  summaries,
  pendingSpaces,
  spaces,
  spacesById,
  activeSpace,
  historyEntries,
  activeHistoryRevision,
  onSelectHistoryRevision,
  otherLabel,
  untitledLabel,
  canWrite,
  unreviewedCount,
  isSilanWriting,
  onStopSilanWriting,
  onNextSilanEdit,
  onKeepAllSilanEdits,
  onDiscussWithHer,
  sideChatOpen,
  onToggleSideChat,
  onMoveToSpace,
  onSelectAncestor,
  onFocusTitle,
  onCreateSubpage,
  onCreateDatabase,
  onTogglePin,
  onToggleReadOnly,
  markdownCopied,
  onCopyMarkdown,
  onArchive,
  onTrash,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly pageId: SilanWorkObjectId | null;
  readonly page: NotePage | undefined;
  readonly pageSummary: SilanNotePage | undefined;
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries: ReadonlyMap<SilanWorkObjectId, SilanNotePage>;
  readonly pendingSpaces: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly spaces: readonly SilanNotesSpaceDescriptor[];
  readonly spacesById: ReadonlyMap<SilanSpaceId, SilanNotesSpaceDescriptor>;
  readonly activeSpace: SilanNotesSpaceDescriptor | null;
  readonly historyEntries: readonly SilanNoteHistoryEntry[];
  readonly activeHistoryRevision: number | null;
  readonly onSelectHistoryRevision: (entry: SilanNoteHistoryEntry | null) => void;
  readonly otherLabel: string;
  readonly untitledLabel: string;
  readonly canWrite: boolean;
  readonly unreviewedCount: number;
  readonly isSilanWriting: boolean;
  readonly onStopSilanWriting: () => void;
  readonly onNextSilanEdit: () => void;
  readonly onKeepAllSilanEdits: () => void;
  readonly onDiscussWithHer: () => void;
  readonly sideChatOpen: boolean;
  readonly onToggleSideChat: () => void;
  readonly onMoveToSpace: (spaceId: SilanSpaceId | null) => void;
  readonly onSelectAncestor: (id: string) => void;
  readonly onFocusTitle: () => void;
  readonly onCreateSubpage: () => void;
  readonly onCreateDatabase: () => void;
  readonly onTogglePin: () => void;
  readonly onToggleReadOnly: () => void;
  readonly markdownCopied: boolean;
  readonly onCopyMarkdown: () => void;
  readonly onArchive: () => void;
  readonly onTrash: () => void;
}) {
  const gt = useGT();
  const notePinLabel =
    page && isNotePinned(page)
      ? gt("Unpin", { $context: "silan note pin" })
      : gt("Pin", { $context: "silan note pin" });
  const crumbs = pageId
    ? buildNoteBreadcrumbSegments({
        pages,
        summaries,
        pendingSpaces,
        spacesById,
        pageId,
        otherLabel,
        untitledLabel,
      })
    : null;
  return (
    <header
      data-testid="silan-notes-topbar"
      className={cn(
        "relative z-10 flex h-13.5 shrink-0 items-center gap-2.5 border-b border-border/60 bg-background px-5 text-xs text-muted-foreground sm:pl-7 xl:h-15",
        isElectron && "drag-region",
      )}
    >
      <nav
        aria-label={gt("Note path")}
        className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-2 text-sm"
      >
        {crumbs ? (
          <>
            <span className="inline-flex min-w-0 shrink-0 items-center gap-2">
              <Link
                to="/notes"
                search={silanEnvironmentSearch(explicitEnvironmentId)}
                className="shrink-0 rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {gt("Notes")}
              </Link>
              <span aria-hidden="true" className="text-muted-foreground/60">
                /
              </span>
            </span>
            {crumbs.prefix
              .filter((segment) => segment.id !== null || segment.spaceId !== undefined)
              .map((segment) => (
                <span
                  key={
                    segment.id ??
                    (segment.spaceId ? `space:${segment.spaceId}` : `section:${segment.label}`)
                  }
                  className="inline-flex min-w-0 items-center gap-2"
                >
                  {segment.spaceId ? (
                    <Link
                      to="/spaces/$spaceId"
                      params={{ spaceId: segment.spaceId }}
                      search={silanEnvironmentSearch(explicitEnvironmentId)}
                      className="inline-flex min-w-0 items-center gap-2 rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      {segment.monogram ? (
                        <SilanSpaceSeal
                          space={{
                            id: segment.spaceId,
                            title: segment.label,
                            monogram: segment.monogram,
                          }}
                          size="sm"
                        />
                      ) : null}
                      <span className="max-w-44 truncate">{segment.label}</span>
                    </Link>
                  ) : segment.id ? (
                    <button
                      type="button"
                      onClick={() => onSelectAncestor(segment.id!)}
                      className="max-w-40 cursor-pointer truncate rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      {segment.label}
                    </button>
                  ) : (
                    <span className="max-w-44 truncate text-muted-foreground">{segment.label}</span>
                  )}
                  <span aria-hidden="true" className="text-muted-foreground/60">
                    /
                  </span>
                </span>
              ))}
            <span className="truncate font-medium text-foreground">{crumbs.currentTitle}</span>
          </>
        ) : (
          <Link
            to="/notes"
            search={silanEnvironmentSearch(explicitEnvironmentId)}
            className="rounded-sm font-medium text-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {gt("Notes")}
          </Link>
        )}
      </nav>

      <span className="flex-1" />

      {page ? (
        <div className="[-webkit-app-region:no-drag] flex shrink-0 items-center gap-2.5">
          {isSilanWriting ? (
            <span
              data-testid="silan-notes-writing-status"
              className="inline-flex items-center gap-1.5 text-xs text-silan-ochre-foreground"
            >
              <span aria-hidden="true" className="size-1.5 rounded-full bg-silan-ochre" />
              <span>{gt("Silan is writing", { $context: "silan notes live writing" })}</span>
              <span aria-hidden="true">·</span>
              <InlineButton tone="default" onClick={onStopSilanWriting}>
                {gt("Stop")}
              </InlineButton>
            </span>
          ) : unreviewedCount > 0 ? (
            <div
              data-testid="silan-notes-review-pill"
              data-silan-notes-rev-pill=""
              className="inline-flex h-7.5 items-center gap-2 rounded-full px-3 text-xs"
            >
              <span>
                {gt("Silan edited {count} sections", {
                  count: unreviewedCount,
                  $context: "silan notes review pill count",
                })}
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onNextSilanEdit}
                className="cursor-pointer font-medium hover:underline focus-visible:underline focus-visible:outline-hidden"
              >
                {gt("Next ↓", { $context: "silan notes review pill next" })}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onKeepAllSilanEdits}
                className="cursor-pointer font-medium hover:underline focus-visible:underline focus-visible:outline-hidden"
              >
                {gt("Keep all", { $context: "silan notes review pill keep all" })}
              </button>
            </div>
          ) : null}
          {activeSpace === null && canWrite && spaces.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={<InlineButton tone="muted" data-testid="silan-notes-topbar-move-space" />}
              >
                {gt("Move to space…", { $context: "silan notes move to space" })}
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuGroup>
                  <MenuGroupLabel>
                    {gt("Spaces", { $context: "silan notes spaces group" })}
                  </MenuGroupLabel>
                  {spaces.map((space) => (
                    <MenuItem key={space.id} onClick={() => onMoveToSpace(space.id)}>
                      <SilanSpaceSeal space={space} size="xs" />
                      <span className="truncate">{space.title}</span>
                    </MenuItem>
                  ))}
                </MenuGroup>
              </MenuPopup>
            </Menu>
          ) : null}
          <InlineButton tone="default" onClick={onDiscussWithHer}>
            {gt("Discuss with Silan", { $context: "silan notes topbar discuss" })}
          </InlineButton>
          {/* Version History Popover */}
          <Popover>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt("Version history")}
                      />
                    }
                  />
                }
              >
                <ClockIcon strokeWidth={1.5} />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{gt("Version history")}</TooltipPopup>
            </Tooltip>
            <PopoverPopup align="end" width="sm">
              <div className="flex flex-col gap-2">
                <div className="text-xs font-medium text-foreground">{gt("Version history")}</div>
                {historyEntries.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{gt("No version history")}</p>
                ) : (
                  <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
                    {historyEntries.map((entry) => {
                      const isCurrentRevision =
                        pageSummary !== undefined && entry.revision === pageSummary.revision;
                      const isSelected = activeHistoryRevision === entry.revision;
                      return (
                        <li key={entry.revision}>
                          <button
                            type="button"
                            data-testid={`silan-note-history-item-${entry.revision}`}
                            aria-current={isSelected ? "true" : undefined}
                            onClick={() =>
                              onSelectHistoryRevision(isCurrentRevision ? null : entry)
                            }
                            className={cn(
                              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-1.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden focus-visible:ring-inset",
                              isSelected && "bg-muted text-foreground",
                            )}
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="font-medium text-foreground">
                                {entry.author.actor === "silan" ? "Silan" : gt("You")}
                              </span>
                              <span className="text-muted-foreground">· v{entry.revision}</span>
                              {isCurrentRevision ? (
                                <span className="rounded-sm bg-muted px-1 py-0.5 text-2xs font-normal text-muted-foreground">
                                  {gt("Current", { $context: "silan machine switcher current" })}
                                </span>
                              ) : null}
                            </div>
                            <span
                              data-silan-mono=""
                              className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums"
                            >
                              {formatShortSilanMonthDay(entry.createdAt)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </PopoverPopup>
          </Popover>

          {/* Right-panel Silan chat toggle */}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant={sideChatOpen ? "secondary" : "ghost-muted"}
                  aria-label={gt("Side chat")}
                  aria-pressed={sideChatOpen}
                  onClick={onToggleSideChat}
                />
              }
            >
              <PanelRightIcon strokeWidth={1.5} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt("Side chat")}</TooltipPopup>
          </Tooltip>

          {markdownCopied ? (
            <span
              role="status"
              data-testid="silan-notes-copied-status"
              className="inline-flex items-center gap-1 text-xs font-medium text-silan-ok-foreground"
            >
              <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
              <span>{gt("Copied")}</span>
            </span>
          ) : null}

          {/* Page Actions Menu */}
          <Menu>
            <Tooltip>
              <TooltipTrigger
                render={
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt("More note actions")}
                      />
                    }
                  />
                }
              >
                <EllipsisIcon strokeWidth={1.5} />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{gt("More")}</TooltipPopup>
            </Tooltip>
            <MenuPopup align="end">
              <MenuItem disabled={!canWrite} onClick={onFocusTitle}>
                {gt("Rename")}
              </MenuItem>
              <MenuItem disabled={!canWrite} onClick={onCreateSubpage}>
                {gt("New subpage")}
              </MenuItem>
              <MenuItem disabled={!canWrite} onClick={onCreateDatabase}>
                {gt("Database")}
              </MenuItem>
              <MenuItem disabled={!canWrite} onClick={onTogglePin}>
                {notePinLabel}
              </MenuItem>
              <MenuSub>
                <MenuSubTrigger disabled={!canWrite}>
                  {gt("Move to space…", { $context: "silan notes move to space" })}
                </MenuSubTrigger>
                <MenuSubPopup>
                  {spaces.length > 0 ? (
                    <MenuGroup>
                      <MenuGroupLabel>
                        {gt("Spaces", { $context: "silan notes spaces group" })}
                      </MenuGroupLabel>
                      {spaces.map((space) => (
                        <MenuItem key={space.id} onClick={() => onMoveToSpace(space.id)}>
                          <SilanSpaceSeal space={space} size="xs" />
                          <span className="truncate">{space.title}</span>
                          {activeSpace?.id === space.id ? (
                            <CheckIcon className="ms-auto size-3.5 text-primary" />
                          ) : null}
                        </MenuItem>
                      ))}
                    </MenuGroup>
                  ) : null}
                  {spaces.length > 0 ? <MenuSeparator /> : null}
                  <MenuItem onClick={() => onMoveToSpace(null)}>
                    <span className="truncate">{otherLabel}</span>
                    {activeSpace === null ? (
                      <CheckIcon className="ms-auto size-3.5 text-primary" />
                    ) : null}
                  </MenuItem>
                </MenuSubPopup>
              </MenuSub>
              <MenuItem disabled={!canWrite} onClick={onToggleReadOnly}>
                {pageSummary?.readOnly ? gt("Unlock note") : gt("Lock as read-only")}
              </MenuItem>
              <MenuItem onClick={onCopyMarkdown}>
                {markdownCopied ? (
                  <>
                    <CheckIcon
                      aria-hidden="true"
                      className="size-3.5 text-silan-ok-foreground"
                      strokeWidth={1.5}
                    />
                    <span>{gt("Copied")}</span>
                  </>
                ) : (
                  gt("Copy as Markdown")
                )}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                disabled={!canWrite || pageSummary?.lifecycle === "archived"}
                onClick={onArchive}
              >
                {gt("Archive")}
              </MenuItem>
              <MenuItem
                variant="destructive"
                disabled={!canWrite || pageSummary?.lifecycle === "trashed"}
                onClick={onTrash}
              >
                {gt("Delete")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
    </header>
  );
}
