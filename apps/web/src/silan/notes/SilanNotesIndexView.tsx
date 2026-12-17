import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  SilanWorkObjectId,
  type SilanNoteBlockId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { newPageWrites } from "@t3tools/notes/model/actions";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useLocale } from "gt-react";
import { ChevronDownIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { SilanConfirmDialog } from "../../components/silan/SilanConfirmDialog";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { useNowMinute } from "../../hooks/useNowMinute";
import { isElectron } from "../../env";
import { cn, isMacPlatform } from "../../lib/utils";
import { silan } from "../../state/silan";
import { openSilanNote } from "../shell/silanNavigation";
import { getSilanSpaceMonogram, useSilanSpaces } from "../spaces/silanSpacesQuery";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import {
  planSilanNoteLifecycleGuard,
  type SilanNoteLifecycleGuardPlan,
} from "./silanNotesEditing.logic";
import {
  resolveNewNoteTargetSpaceId,
  resolveSilanNotesSearchKeyAction,
  searchSilanNotePages,
  type SilanNotesSpaceDescriptor,
} from "./silanNotes.logic";
import {
  buildSilanNotesIndexRows,
  formatSilanNotesIndexTimestamp,
  partitionSilanNotesIndexRows,
  resolveSilanNotesIndexSpaceFilter,
  SILAN_NOTES_INDEX_VIEWS,
  type SilanNotesIndexRow,
  type SilanNotesIndexView,
} from "./silanNotesIndex.logic";
import { SilanNotesIndexRowView } from "./SilanNotesIndexRow";
import { requestSilanNoteTitleFocus, useSilanNotesIndexPrefs } from "./silanNotesStorage";
import {
  isImeComposing,
  mergeSilanNotesSearchHits,
  useSilanNotesFtsSearch,
} from "./useSilanNotesSearch";

const validId = Schema.is(SilanWorkObjectId);

export default function SilanNotesIndexView({
  environmentId,
  explicitEnvironmentId,
  online,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly online: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const nowIso = useNowMinute();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const editor = silan.notes.editor(registry, environmentId);
  const canWrite = useAtomValue(silan.notes.mutate.permissionAtom(environmentId)) && online;

  const state = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);

  const spacesQuery = useSilanSpaces(online ? environmentId : null);
  const spaceDescriptors = spacesQuery.spaces.map((space): SilanNotesSpaceDescriptor => ({
    id: space.id,
    title: space.title,
    monogram: getSilanSpaceMonogram(space.title),
  }));
  const spacesById = new Map<SilanSpaceId, SilanNotesSpaceDescriptor>(
    spaceDescriptors.map((item) => [item.id, item]),
  );
  const knownSpaceIds = new Set(spaceDescriptors.map((space) => space.id));

  const { view, setView, spaceFilter, setSpaceFilter } = useSilanNotesIndexPrefs(environmentId);
  const [query, setQuery] = useState("");
  const [searchHighlightIndex, setSearchHighlightIndex] = useState(0);
  const [confirmPermanentDelete, setConfirmPermanentDelete] =
    useState<SilanNoteLifecycleGuardPlan | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchListRef = useRef<HTMLDivElement>(null);

  const untitledLabel = gt("Untitled");
  const unassignedLabel = gt("Unassigned", { $context: "silan notes unassigned space" });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load active, archived, and trashed lists for the management index.
  useEffect(() => {
    if (online) void editor.listAllLifecycles();
  }, [editor, online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- "/" focuses the index search box while focus is outside editable fields.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const effectiveSpaceFilter = resolveSilanNotesIndexSpaceFilter(spaceFilter, knownSpaceIds);
  const rows = buildSilanNotesIndexRows({
    summaries: snapshot.summaries,
    pages: state.pages,
    pendingSpaces: snapshot.pendingSpaces,
    untitledLabel,
  });
  const { counts, sections, visible } = partitionSilanNotesIndexRows({
    rows,
    view,
    spaceFilter: effectiveSpaceFilter,
  });
  const totalActive = rows.filter((row) => row.lifecycle === "active").length;

  const ftsScope = effectiveSpaceFilter.kind === "space" ? effectiveSpaceFilter.spaceId : undefined;
  const { ftsPages, searching } = useSilanNotesFtsSearch({
    environmentId,
    enabled: online,
    query,
    spaceId: ftsScope,
  });
  const localHits = searchSilanNotePages({
    pages: state.pages,
    summaries: snapshot.summaries,
    pendingSpaces: snapshot.pendingSpaces,
    spacesById,
    query,
    otherLabel: unassignedLabel,
    untitledLabel,
  }).filter((hit) => (ftsScope === undefined ? true : hit.spaceId === ftsScope));
  const searchHits = mergeSilanNotesSearchHits({
    localHits,
    ftsPages,
    query,
    summaries: snapshot.summaries,
    spacesById,
    otherLabel: unassignedLabel,
    untitledLabel,
  });
  const isSearching = query.trim().length > 0;

  const openNote = (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => {
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId,
      ...(blockId !== undefined ? { blockId } : {}),
    });
  };

  const createNote = (kind: "document" | "database", title?: string) => {
    if (!canWrite) return;
    const author = { id: environmentId, name: environmentId };
    const { id, mutations } = newPageWrites(
      editor.getState(),
      { kind, parentId: null, block: false, ...(title !== undefined ? { title } : {}) },
      author,
    );
    if (validId(id)) {
      editor.setPendingPageSpace(
        id,
        resolveNewNoteTargetSpaceId({ spaceFilter: effectiveSpaceFilter, knownSpaceIds }),
      );
    }
    editor.commit(mutations);
    if (!validId(id)) return;
    requestSilanNoteTitleFocus(id);
    openNote(id);
  };

  const requestPermanentDelete = (id: SilanWorkObjectId) => {
    const plan = planSilanNoteLifecycleGuard({
      action: "permanentlyDelete",
      ids: [id],
      pages: state.pages,
      summaries: snapshot.summaries,
      untitledLabel,
    });
    if (plan) setConfirmPermanentDelete(plan);
  };

  const viewLabels: Record<SilanNotesIndexView, string> = {
    all: gt("All", { $context: "silan notes index tab all" }),
    pinned: gt("Pinned", { $context: "silan notes index tab pinned" }),
    databases: gt("Databases", { $context: "silan notes index tab databases" }),
    unassigned: gt("Unassigned", { $context: "silan notes index tab unassigned" }),
    archived: gt("Archived", { $context: "silan notes index tab archived" }),
    trashed: gt("Recently deleted", { $context: "silan notes index tab trashed" }),
  };

  const spaceFilterLabel =
    effectiveSpaceFilter.kind === "space"
      ? (spacesById.get(effectiveSpaceFilter.spaceId)?.title ?? unassignedLabel)
      : effectiveSpaceFilter.kind === "other"
        ? unassignedLabel
        : gt("All spaces", { $context: "silan notes index space filter all" });

  const emptyMessage = isSearching
    ? searching
      ? gt("Searching notes…")
      : gt("No matching notes")
    : view === "trashed"
      ? gt("Trash is empty")
      : view === "archived"
        ? gt("No archived notes")
        : gt("No notes yet");

  const renderRow = (row: SilanNotesIndexRow) => (
    <SilanNotesIndexRowView
      key={row.id}
      row={row}
      editor={editor}
      environmentId={environmentId}
      canWrite={canWrite}
      spaceDescriptor={row.spaceId !== null ? spacesById.get(row.spaceId) : undefined}
      spaces={spaceDescriptors}
      untitledLabel={untitledLabel}
      unassignedLabel={unassignedLabel}
      timestamp={formatSilanNotesIndexTimestamp(row.updatedAt, nowIso, locale, gt("Yesterday"))}
      onOpen={openNote}
      onRequestPermanentDelete={requestPermanentDelete}
    />
  );

  return (
    <div
      data-testid="silan-notes-index"
      className="flex min-h-0 w-full flex-1 flex-col bg-background"
    >
      <WorkspacePageHeader electron={isElectron} data-testid="silan-notes-index-topbar">
        <h1 className="min-w-0 truncate text-sm font-medium">
          <T>Notes</T>
        </h1>
        <span data-silan-mono="" className="text-xs font-normal text-muted-foreground tabular-nums">
          {totalActive}
        </span>
        <span className="flex-1" />
        <Button
          size="xs"
          variant="secondary"
          disabled={!canWrite}
          onClick={() => createNote("database")}
        >
          <PlusIcon />
          <T>Database</T>
        </Button>
        <Button size="xs" disabled={!canWrite} onClick={() => createNote("document")}>
          <PlusIcon />
          <T>New note</T>
        </Button>
      </WorkspacePageHeader>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-165 flex-col gap-4 px-4 py-4 sm:px-12 sm:py-5 lg:px-16">
          <div className="flex h-9 shrink-0 items-center gap-2.5 rounded-lg bg-silan-mist px-3 transition-colors focus-within:bg-background focus-within:ring-1 focus-within:ring-ring focus-within:ring-inset">
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              aria-label={gt("Search notes…", { $context: "silan notes index search" })}
              placeholder={gt("Search notes…", { $context: "silan notes index search" })}
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchHighlightIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !isImeComposing(event)) {
                  event.preventDefault();
                  if (query.length > 0) {
                    setQuery("");
                    setSearchHighlightIndex(0);
                  }
                  event.currentTarget.blur();
                  return;
                }
                const action = resolveSilanNotesSearchKeyAction({
                  key: event.key,
                  metaKey: event.metaKey,
                  ctrlKey: event.ctrlKey,
                  isComposing: isImeComposing(event),
                  query,
                  hits: searchHits,
                  activeIndex: searchHighlightIndex,
                  canWrite,
                });
                if (action.kind === "noop") return;
                event.preventDefault();
                if (action.kind === "move") {
                  setSearchHighlightIndex(action.nextIndex);
                  searchListRef.current
                    ?.querySelector<HTMLElement>(`[data-search-hit-index="${action.nextIndex}"]`)
                    ?.scrollIntoView({ block: "nearest" });
                } else if (action.kind === "open") {
                  const matchedHit = searchHits.find((hit) => hit.id === action.pageId);
                  openNote(action.pageId, matchedHit?.blockId);
                  setQuery("");
                  setSearchHighlightIndex(0);
                } else if (action.kind === "create") {
                  createNote("document", action.title);
                } else if (action.kind === "clear") {
                  setQuery("");
                  setSearchHighlightIndex(0);
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden placeholder:text-muted-foreground"
            />
            {query ? (
              <button
                type="button"
                aria-label={gt("Clear search")}
                onClick={() => {
                  setQuery("");
                  setSearchHighlightIndex(0);
                }}
                className="grid size-5 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-silan-row hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            ) : (
              <kbd
                aria-hidden="true"
                data-silan-mono=""
                className="shrink-0 text-2xs font-normal text-muted-foreground"
              >
                /
              </kbd>
            )}
          </div>

          <div
            data-testid="silan-notes-index-filters"
            className="flex items-center justify-between gap-2 border-b border-border pb-2"
          >
            <div
              data-silan-notes-filter-tabs=""
              className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap"
            >
              {/* Empty filters stay hidden until they hold something, except the one in use. */}
              {SILAN_NOTES_INDEX_VIEWS.filter(
                (item) => item === "all" || item === view || counts[item] > 0,
              ).map((item) => (
                <button
                  key={item}
                  type="button"
                  data-testid={`silan-notes-index-tab-${item}`}
                  aria-pressed={view === item}
                  onClick={() => setView(item)}
                  className={cn(
                    "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs whitespace-nowrap transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    view === item
                      ? "bg-silan-row-on font-medium text-foreground"
                      : "text-muted-foreground hover:bg-silan-row hover:text-foreground",
                  )}
                >
                  <span>{viewLabels[item]}</span>
                  <span data-silan-mono="" className="text-muted-foreground tabular-nums">
                    {counts[item]}
                  </span>
                </button>
              ))}
            </div>
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    data-testid="silan-notes-index-space-filter"
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/75 px-2 py-1 text-xs whitespace-nowrap text-muted-foreground transition-colors outline-hidden hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  />
                }
              >
                <span className="max-w-28 truncate sm:max-w-32">{spaceFilterLabel}</span>
                <ChevronDownIcon className="size-3.5 shrink-0" />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => setSpaceFilter({ kind: "all" })}>
                  <T>All spaces</T>
                  {effectiveSpaceFilter.kind === "all" ? (
                    <span aria-hidden="true" className="ms-auto text-primary">
                      ✓
                    </span>
                  ) : null}
                </MenuItem>
                {spaceDescriptors.length > 0 ? <MenuSeparator /> : null}
                {spaceDescriptors.map((space) => (
                  <MenuItem
                    key={space.id}
                    onClick={() => setSpaceFilter({ kind: "space", spaceId: space.id })}
                  >
                    <SilanSpaceSeal space={space} size="xs" />
                    <span className="truncate">{space.title}</span>
                    {effectiveSpaceFilter.kind === "space" &&
                    effectiveSpaceFilter.spaceId === space.id ? (
                      <span aria-hidden="true" className="ms-auto text-primary">
                        ✓
                      </span>
                    ) : null}
                  </MenuItem>
                ))}
                {spaceDescriptors.length > 0 ? <MenuSeparator /> : null}
                <MenuItem onClick={() => setSpaceFilter({ kind: "other" })}>
                  <T>Unassigned</T>
                  {effectiveSpaceFilter.kind === "other" ? (
                    <span aria-hidden="true" className="ms-auto text-primary">
                      ✓
                    </span>
                  ) : null}
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>

          {isSearching ? (
            <div ref={searchListRef} className="flex flex-col gap-0.5">
              {searchHits.length === 0 ? (
                <p role="status" className="py-8 text-center text-sm text-muted-foreground">
                  {emptyMessage}
                </p>
              ) : (
                searchHits.map((hit, index) => {
                  const before = hit.title.slice(0, hit.matchStart);
                  const matched = hit.title.slice(hit.matchStart, hit.matchEnd);
                  const after = hit.title.slice(hit.matchEnd);
                  return (
                    <button
                      key={hit.id}
                      type="button"
                      data-search-hit-index={index}
                      data-active={index === searchHighlightIndex ? "true" : undefined}
                      onMouseEnter={() => setSearchHighlightIndex(index)}
                      onClick={() => {
                        openNote(hit.id, hit.blockId);
                        setQuery("");
                      }}
                      className={cn(
                        "flex w-full cursor-pointer flex-col items-start rounded-lg px-3 py-1.5 text-start outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                        index === searchHighlightIndex && "bg-silan-row-on",
                      )}
                    >
                      <span className="w-full truncate text-sm leading-5 text-foreground">
                        {before}
                        <span className="font-medium text-primary">{matched}</span>
                        {after}
                      </span>
                      {hit.snippet ? (
                        <span className="line-clamp-2 w-full text-xs leading-4 text-muted-foreground/90">
                          {hit.snippet}
                        </span>
                      ) : null}
                      <span className="w-full truncate text-xs leading-4 text-muted-foreground">
                        {hit.pathLabel}
                      </span>
                    </button>
                  );
                })
              )}
              {canWrite ? (
                <button
                  type="button"
                  onClick={() => createNote("document", query.trim())}
                  className="mt-1 flex h-8 w-full cursor-pointer items-center gap-2 border-t border-border px-3 pt-1 text-start text-xs font-medium text-primary outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {gt('+ New "{query}"', {
                      query: query.trim(),
                      $context: "silan notes quick create from search",
                    })}
                  </span>
                  <kbd
                    aria-hidden="true"
                    data-silan-mono=""
                    className="shrink-0 text-2xs font-normal text-muted-foreground"
                  >
                    {isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵"}
                  </kbd>
                </button>
              ) : null}
            </div>
          ) : visible.length === 0 ? (
            <div
              data-silan-notes-empty=""
              className="flex flex-col items-center gap-2 py-10 text-center"
            >
              <p className="text-silan-heading font-medium text-foreground">{emptyMessage}</p>
              {view === "all" && counts.all === 0 ? (
                <p className="max-w-100 text-sm text-muted-foreground">
                  <T>
                    Notes are documents you and Silan can both edit. Everything here is searchable
                    with ⌘K.
                  </T>
                </p>
              ) : null}
              {view === "all" && canWrite ? (
                <Button size="sm" onClick={() => createNote("document")}>
                  <T>New note</T>
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col">
              {sections.pinned.length > 0 ? (
                <>
                  <div className="flex items-center justify-between border-b border-border/60 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
                    <h2>
                      <T>Pinned</T>
                    </h2>
                    <span data-silan-mono="" className="text-2xs font-normal tabular-nums">
                      {sections.pinned.length}
                    </span>
                  </div>
                  {sections.pinned.map(renderRow)}
                </>
              ) : null}
              {sections.recent.length > 0 ? (
                <>
                  {view === "all" ? (
                    <div className="flex items-center justify-between border-b border-border/60 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
                      <h2>
                        <T>Recently updated</T>
                      </h2>
                      <span data-silan-mono="" className="text-2xs font-normal tabular-nums">
                        {sections.recent.length}
                      </span>
                    </div>
                  ) : null}
                  {sections.recent.map(renderRow)}
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <SilanConfirmDialog
        open={confirmPermanentDelete !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmPermanentDelete(null);
        }}
        title={
          confirmPermanentDelete && confirmPermanentDelete.ids.length === 1
            ? gt('Delete "{title}" permanently?', {
                title: confirmPermanentDelete.titles[0]!,
                $context: "silan notes permanent delete title",
              })
            : gt("Delete {count} notes permanently?", {
                count: confirmPermanentDelete?.ids.length ?? 0,
                $context: "silan notes permanent delete title plural",
              })
        }
        consequence={
          confirmPermanentDelete && confirmPermanentDelete.ids.length > 1
            ? gt(
                "This permanently removes these notes and their version histories. They cannot be restored.",
                { $context: "silan notes permanent delete consequence plural" },
              )
            : gt(
                "This permanently removes the note and its version history. It cannot be restored.",
                { $context: "silan notes permanent delete consequence" },
              )
        }
        confirmLabel={gt("Delete permanently", { $context: "silan notes delete permanently" })}
        pendingLabel={gt("Deleting…", { $context: "silan notes delete permanently pending" })}
        fallbackError={gt("Could not delete this note. Check the connection and try again.")}
        onConfirm={async () => {
          const target = confirmPermanentDelete;
          if (!target) return false;
          const ok = await editor.permanentlyDeletePages(target.ids);
          if (!ok) return false;
          showSilanUndoToast({
            message:
              target.ids.length === 1
                ? gt('Deleted "{title}" permanently', {
                    title: target.titles[0]!,
                    $context: "silan notes permanently deleted toast",
                  })
                : gt("Deleted {count} notes permanently", {
                    count: target.ids.length,
                    $context: "silan notes permanently deleted plural toast",
                  }),
            durationMs: 3_000,
          });
          return true;
        }}
      />
    </div>
  );
}
