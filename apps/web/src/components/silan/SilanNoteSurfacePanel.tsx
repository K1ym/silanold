import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanWorkObjectId,
  type SilanNoteBlockId,
  type SilanRevision,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanObjectRef, type SilanNotePage } from "@t3tools/contracts/silan/notes";
import { UiProvider } from "@t3tools/notes/app/ui-context";
import { WorkspaceProvider, useWorkspace } from "@t3tools/notes/app/workspace-context";
import { pageName } from "@t3tools/notes/core/block-tree";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { LAND_EVENT, requestLanding } from "@t3tools/notes/editor/landing";
import { Link, useLocation } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import {
  parseSilanPanelRef,
  type SilanNoteSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import { SilanNoteAuthorshipLayer } from "../../silan/notes/SilanNoteAuthorshipLayer";
import {
  SilanNoteBacklinksFooter,
  useSilanWikiLinkOptions,
} from "../../silan/notes/SilanNoteBacklinksFooter";
import { SilanSelectionActions } from "../../silan/notes/SilanSelectionActions";
import { resolveNoteEffectiveSpaceId } from "../../silan/notes/silanNotes.logic";
import {
  mergeRestoredSilanBlockAuthors,
  resolveSilanNoteAuthorship,
  type SilanNoteBlockAuthorRecord,
} from "../../silan/notes/silanNotesEditing.logic";
import { useSilanNoteFocus } from "../../silan/notes/silanNotesBlockFocus";
import { deleteSilanAuthoredBlockWithUndo } from "../../silan/notes/silanNotesGuards";
import {
  loadSilanNoteReadingFolds,
  useSilanNotesRestoredAuthors,
  useSilanNotesReviewed,
} from "../../silan/notes/silanNotesStorage";
import { silanEnvironmentSearch } from "../../silan/shell/silanSearch";
import { focusSilanComposer } from "../../silan/shell/silanShellState";
import { SilanSpaceSeal } from "../../silan/spaces/SilanSpaceSeal";
import { useSilanSpaces } from "../../silan/spaces/silanSpacesQuery";
import { useEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import { useNoteFileStore } from "../../state/noteFiles";
import { silan, silanDrafts } from "../../state/silan";
import { Button, InlineButton } from "../ui/button";
import { NotesSurface } from "./NotesSurface";
import { validateSilanSearch } from "./SilanConversation.logic";
import { SilanPaper, SilanPaperCallout } from "./SilanPaper";

const validRef = Schema.is(SilanObjectRef);
const validId = Schema.is(SilanWorkObjectId);
const validConversationId = Schema.is(SilanConversationId);
const unloadGuards = new WeakSet<object>();
const foldsByEditor = new WeakMap<object, ReturnType<typeof loadSilanNoteReadingFolds>>();

export default function SilanNoteSurfacePanel({
  hostRef,
  environmentId,
  explicitEnvironmentId,
  surface,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly surface: SilanNoteSurface;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const urlEnvironmentId = useLocation({
    select: (location) =>
      validateSilanSearch(location.search as Record<string, unknown>).environmentId,
  });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const envSearch = silanEnvironmentSearch(
    explicitEnvironmentId ??
      urlEnvironmentId ??
      (primaryEnvironmentId !== null && environmentId !== primaryEnvironmentId
        ? environmentId
        : undefined),
  );
  const environment = useEnvironment(environmentId);
  const online = environment?.connection.phase === "connected";
  const editor = silan.notes.editor(registry, environmentId);
  const canWrite = useAtomValue(silan.notes.mutate.permissionAtom(environmentId));
  const state = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const panel = useRightPanelStore((store) => store.silanNotesByEnvironment[environmentId]);
  const updatePanel = useRightPanelStore((store) => store.updateSilanNotesPanel);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [activeReviewBlockId, setActiveReviewBlockId] = useState<string | null>(null);
  const [focusBlockId, setFocusBlockId] = useState<SilanNoteBlockId | undefined>(undefined);

  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const botNamesById = new Map<SilanBotId, string>();
  for (const bot of botRoster?.bots ?? []) {
    botNamesById.set(bot.id, bot.name);
  }
  const { reviewed, markBlocksReviewed } = useSilanNotesReviewed(environmentId);
  const restoredAuthorsByPage = useSilanNotesRestoredAuthors(environmentId);
  const [collapsingBlockIds, setCollapsingBlockIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const { spacesById } = useSilanSpaces(online ? environmentId : null);
  const noteFileStore = useNoteFileStore(online ? environmentId : null);

  const pageId = validId(surface.pageId) ? surface.pageId : null;
  const page = pageId ? state.pages[pageId] : undefined;
  const pageSummary = pageId ? snapshot.summaries.get(pageId) : undefined;
  const resolvedTitle = page ? pageName(page) : "";
  const activeSpaceId = pageId
    ? resolveNoteEffectiveSpaceId({
        pageId,
        pages: state.pages,
        summaries: snapshot.summaries,
        pendingSpaces: snapshot.pendingSpaces,
      })
    : null;
  const activeSpace = activeSpaceId !== null ? (spacesById.get(activeSpaceId) ?? null) : null;
  const reference =
    validRef(panel?.reference) && panel.reference.objectId === pageId ? panel.reference : null;
  const loadStatus = pageId ? editor.pageLoadStatus(pageId) : "idle";

  const mergedBlockAuthors = mergeRestoredSilanBlockAuthors({
    page,
    blockAuthors: pageId ? snapshot.blockAuthors.get(pageId) : undefined,
    restoredAuthors: pageId ? restoredAuthorsByPage[pageId] : undefined,
  });

  const { byBlockId: rawAuthorshipByBlockId, unreviewedSilanBlockIds: rawUnreviewedBlockIds } =
    resolveSilanNoteAuthorship({
      page,
      summary: pageSummary,
      blockAuthors: mergedBlockAuthors,
      reviewedByBlockId: pageId ? reviewed[pageId] : undefined,
      botNamesById,
    });
  const authorshipByBlockId =
    collapsingBlockIds.size === 0
      ? rawAuthorshipByBlockId
      : new Map(
          [...rawAuthorshipByBlockId].filter(([blockId]) => !collapsingBlockIds.has(blockId)),
        );
  const unreviewedSilanBlockIds =
    collapsingBlockIds.size === 0
      ? rawUnreviewedBlockIds
      : rawUnreviewedBlockIds.filter((blockId) => !collapsingBlockIds.has(blockId));

  const handleBlockCollapseChange = (blockId: string, collapsing: boolean) => {
    setCollapsingBlockIds((prev) => {
      if (collapsing ? prev.has(blockId) : !prev.has(blockId)) return prev;
      const next = new Set(prev);
      if (collapsing) next.add(blockId);
      else next.delete(blockId);
      return next;
    });
  };

  const choosePage = useStableCallback((id: string) => {
    if (!validId(id)) return;
    setActiveReviewBlockId(null);
    setFocusBlockId(undefined);
    const targetPage = state.pages[id];
    useRightPanelStore.getState().openSilanNote(hostRef, {
      pageId: id,
      ...(targetPage ? { title: pageName(targetPage) } : {}),
    });
  });

  const openBacklink = useStableCallback(
    (sourceObjectId: SilanWorkObjectId, sourceBlockId: SilanNoteBlockId) => {
      setActiveReviewBlockId(null);
      setFocusBlockId(sourceBlockId);
      const targetPage = state.pages[sourceObjectId];
      useRightPanelStore.getState().openSilanNote(hostRef, {
        pageId: sourceObjectId,
        ...(targetPage ? { title: pageName(targetPage) } : {}),
      });
    },
  );

  let folds = foldsByEditor.get(editor);
  if (!folds) {
    folds = loadSilanNoteReadingFolds(environmentId);
    foldsByEditor.set(editor, folds);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Warn before unloading an unsaved note draft
  useEffect(() => {
    if (unloadGuards.has(editor)) return;
    unloadGuards.add(editor);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    editor.subscribe(() => {
      if (editor.getSnapshot().status === "saved") window.removeEventListener("beforeunload", warn);
      else window.addEventListener("beforeunload", warn);
    });
  }, [editor]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Request current notes list when online
  useEffect(() => {
    if (online) void editor.list();
  }, [editor, online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh this tab's note page on mount, reconnect, and window focus
  useEffect(() => {
    if (!pageId || !online) return;
    const refresh = () => {
      void editor.refresh(pageId);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [editor, pageId, online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the right-panel tab label synced with the live note title
  useEffect(() => {
    if (!pageId || !page) return;
    useRightPanelStore.getState().renameSilanNote(hostRef, pageId, resolvedTitle);
  }, [hostRef, page, pageId, resolvedTitle]);

  const statusText = {
    saved: gt("Saved", { $context: "silan note save state" }),
    dirty: gt("Unsaved changes"),
    saving: gt("Saving changes…"),
    error: gt("Save failed. Your edits are still here."),
    conflict: gt("This note changed elsewhere. Your edits are still here."),
    invalid: gt("These changes could not be saved. Edit or undo changes and retry."),
  }[snapshot.status];

  const handleKeepAll = () => {
    if (!pageId || unreviewedSilanBlockIds.length === 0) return;
    const entries = unreviewedSilanBlockIds.flatMap((blockId) => {
      const info = authorshipByBlockId.get(blockId);
      return info ? [{ blockId, revision: info.revision }] : [];
    });
    markBlocksReviewed(pageId, entries);
    setActiveReviewBlockId(null);
  };

  return (
    <div
      data-testid="silan-note-surface"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background [&>.notes-editor-scope]:flex [&>.notes-editor-scope]:min-h-0 [&>.notes-editor-scope]:flex-1 [&>.notes-editor-scope]:flex-col"
    >
      <WorkspaceProvider
        editor={editor}
        folds={folds}
        memberId={environmentId}
        files={noteFileStore}
        pageId={pageId ?? ""}
        selectPage={choosePage}
      >
        <NoteTabSubbar
          activeSpace={activeSpace}
          canWrite={canWrite && online}
          unreviewedCount={unreviewedSilanBlockIds.length}
          onKeepAll={handleKeepAll}
          onRefresh={() => {
            void editor.list();
            if (pageId) void editor.refresh(pageId);
          }}
        />

        {loadStatus === "error" ||
        snapshot.status === "error" ||
        snapshot.status === "invalid" ||
        snapshot.status === "conflict" ? (
          <div className="px-3.5 py-2">
            <SilanPaperCallout
              tone={snapshot.status === "conflict" ? "ochre" : "danger"}
              role={snapshot.status === "conflict" ? "status" : "alert"}
              actions={
                <>
                  {loadStatus === "error" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!online}
                      onClick={() => pageId && void editor.refresh(pageId)}
                    >
                      <T>Retry loading note</T>
                    </Button>
                  ) : null}
                  {snapshot.status === "error" || snapshot.status === "invalid" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!online}
                      onClick={() => void editor.save()}
                    >
                      <T>Retry save</T>
                    </Button>
                  ) : null}
                  {snapshot.status === "conflict" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!online}
                      onClick={() => void editor.reconcile()}
                    >
                      <T>Keep my edits and retry</T>
                    </Button>
                  ) : null}
                </>
              }
            >
              <span className="text-xs">{statusText}</span>
            </SilanPaperCallout>
          </div>
        ) : null}

        {reference ? (
          <div className="flex items-center gap-1.5 border-b border-border/60 px-3.5 py-1.5">
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                const block = reference.blockIds?.[0];
                if (block) requestLanding(reference.objectId, block);
                if (reference.objectId === pageId && block) {
                  window.dispatchEvent(new Event(LAND_EVENT));
                } else {
                  choosePage(reference.objectId);
                }
              }}
            >
              {reference.blockIds ? <T>Shared blocks</T> : <T>Shared note</T>}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => updatePanel(environmentId, { reference: null })}
            >
              <T>Clear selection</T>
            </Button>
          </div>
        ) : null}

        <div
          ref={viewportRef}
          data-notes-editor-scroller=""
          className="min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-y-contain"
        >
          <NotesSurface editorViewport mode="panel" className="min-h-full">
            <UiProvider
              dismissLabel={gt("Dismiss")}
              fileUnavailable={gt("File uploads are unavailable in Notes.")}
              pasteLinkPlaceholder={gt("Paste link", { $context: "notes link input placeholder" })}
              filterPlaceholder={gt("Filter", { $context: "notes icon filter placeholder" })}
            >
              {page && !page.body_unread && !page.archived ? (
                <SidePanelDocumentBody
                  environmentId={environmentId}
                  editor={editor}
                  page={page}
                  pageRevision={pageSummary?.revision}
                  focusBlockId={focusBlockId}
                  activeSpaceId={activeSpaceId}
                  pages={state.pages}
                  summaries={snapshot.summaries}
                  pendingSpaces={snapshot.pendingSpaces}
                  online={online}
                  canWrite={canWrite && online}
                  readOnly={!editor.canEdit(page.id) || (online && !canWrite)}
                  viewportRef={viewportRef}
                  blockAuthors={mergedBlockAuthors}
                  authorshipByBlockId={authorshipByBlockId}
                  activeReviewBlockId={activeReviewBlockId}
                  canEditPage={editor.canEdit}
                  onBlockCollapseChange={handleBlockCollapseChange}
                  onClearActiveReviewBlock={() => setActiveReviewBlockId(null)}
                  onKeepBlock={(blockId, rev) => {
                    markBlocksReviewed(page.id, [{ blockId, revision: rev }]);
                  }}
                  onOpenLinkedPage={(targetId) => choosePage(targetId)}
                  onSelectBacklink={openBacklink}
                  onAskSilan={(blockIds, promptText) => {
                    const selected = {
                      kind: "note" as const,
                      objectId: page.id,
                      ...(blockIds.length ? { blockIds } : {}),
                    };
                    if (validRef(selected)) updatePanel(environmentId, { reference: selected });
                    if (promptText?.trim()) {
                      const parsedHost = parseSilanPanelRef(hostRef);
                      if (parsedHost?.kind === "topic") {
                        const targetConversationId =
                          parsedHost.conversationId &&
                          validConversationId(parsedHost.conversationId)
                            ? parsedHost.conversationId
                            : null;
                        silanDrafts.setText(
                          registry,
                          environmentId,
                          targetConversationId,
                          promptText,
                        );
                      }
                    }
                    focusSilanComposer();
                  }}
                />
              ) : (
                <SilanPaper
                  width="panel"
                  className="flex flex-col items-center gap-3 py-10 text-center"
                >
                  {loadStatus === "loading" || snapshot.listing ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      <T>Loading notes…</T>
                    </p>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      <T>Choose or create a note.</T>
                    </p>
                  )}
                </SilanPaper>
              )}
            </UiProvider>
          </NotesSurface>
        </div>

        <div className="hidden shrink-0 items-center justify-between gap-2 border-t border-border/70 px-4 py-2 text-xs sm:flex">
          <span className="min-w-0 truncate text-muted-foreground">{statusText}</span>
          <Link
            to="/notes"
            search={{ ...envSearch, ...(pageId ? { pageId } : {}) }}
            onClick={() => {
              if (pageId) updatePanel(environmentId, { pageId });
            }}
            className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
          >
            <span>{gt("Open in Notes")}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3" />
          </Link>
        </div>
      </WorkspaceProvider>
    </div>
  );
}

function SidePanelDocumentBody({
  environmentId,
  editor,
  page,
  pageRevision,
  focusBlockId,
  activeSpaceId,
  pages,
  summaries,
  pendingSpaces,
  online,
  canWrite,
  readOnly,
  viewportRef,
  blockAuthors,
  authorshipByBlockId,
  activeReviewBlockId,
  canEditPage,
  onBlockCollapseChange,
  onClearActiveReviewBlock,
  onKeepBlock,
  onOpenLinkedPage,
  onSelectBacklink,
  onAskSilan,
}: {
  readonly environmentId: EnvironmentId;
  readonly editor: ReturnType<typeof silan.notes.editor>;
  readonly page: NonNullable<
    ReturnType<ReturnType<typeof silan.notes.editor>["getState"]>["pages"][string]
  >;
  readonly pageRevision: SilanRevision | undefined;
  readonly focusBlockId?: SilanNoteBlockId | undefined;
  readonly activeSpaceId: SilanSpaceId | null;
  readonly pages: Readonly<
    Record<
      string,
      NonNullable<ReturnType<ReturnType<typeof silan.notes.editor>["getState"]>["pages"][string]>
    >
  >;
  readonly summaries: ReadonlyMap<SilanWorkObjectId, SilanNotePage>;
  readonly pendingSpaces: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly online: boolean;
  readonly canWrite: boolean;
  readonly readOnly: boolean;
  readonly viewportRef: React.RefObject<HTMLDivElement | null>;
  readonly blockAuthors: ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined;
  readonly authorshipByBlockId: ReturnType<typeof resolveSilanNoteAuthorship>["byBlockId"];
  readonly activeReviewBlockId: string | null;
  readonly canEditPage: (pageId: string) => boolean;
  readonly onBlockCollapseChange: (blockId: string, collapsing: boolean) => void;
  readonly onClearActiveReviewBlock: () => void;
  readonly onKeepBlock: (blockId: string, revision: number) => void;
  readonly onOpenLinkedPage: (pageId: string, options: { readonly split: boolean }) => void;
  readonly onSelectBacklink: (
    sourceObjectId: SilanWorkObjectId,
    sourceBlockId: SilanNoteBlockId,
  ) => void;
  readonly onAskSilan: (blockIds: readonly string[], promptText?: string) => void;
}) {
  const { applyBlockMutations } = useWorkspace();
  const wikiLinks = useSilanWikiLinkOptions({
    environmentId,
    editor,
    pageId: page.id,
    activeSpaceId,
    pages,
    summaries,
    pendingSpaces,
    canWrite,
    onOpenLinkedPage,
  });

  useSilanNoteFocus({ viewportRef, page, readOnly, focusBlockId });

  return (
    <>
      <DocumentEditor
        key={page.id}
        page={page}
        readOnly={readOnly}
        renderSelectionToolbar={(fmt, acts) => (
          <SilanSelectionActions
            page={page}
            state={fmt}
            actions={acts}
            environmentId={environmentId}
            objectId={page.id as SilanWorkObjectId}
            revision={pageRevision}
            onAskSilan={(blockIds, promptText) => onAskSilan(blockIds, promptText)}
          />
        )}
        wikiLinks={wikiLinks}
        footer={
          validId(page.id) ? (
            <SilanNoteBacklinksFooter
              environmentId={environmentId}
              pageId={page.id}
              targetTitle={pageName(page)}
              online={online}
              compact
              onSelectBacklink={onSelectBacklink}
            />
          ) : null
        }
      />
      <SilanNoteAuthorshipLayer
        viewportRef={viewportRef}
        authorshipByBlockId={authorshipByBlockId}
        activeReviewBlockId={activeReviewBlockId}
        onClearActiveReviewBlock={onClearActiveReviewBlock}
        onKeepBlock={onKeepBlock}
        onRevertBlock={(blockId) => {
          if (readOnly) return;
          deleteSilanAuthoredBlockWithUndo({
            environmentId,
            page,
            blockId,
            blockAuthor: blockAuthors?.get(blockId),
            viewportElement: viewportRef.current,
            canEditPage,
            applyBlockMutations,
            onCollapseChange: onBlockCollapseChange,
          });
        }}
      />
    </>
  );
}

function NoteTabSubbar({
  activeSpace,
  canWrite,
  unreviewedCount,
  onKeepAll,
  onRefresh,
}: {
  readonly activeSpace: { readonly id: string; readonly title: string } | null;
  readonly canWrite: boolean;
  readonly unreviewedCount: number;
  readonly onKeepAll: () => void;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const { createPage } = useWorkspace();
  return (
    <div
      data-silan-note-peek-meta=""
      className="flex min-h-9 shrink-0 items-center justify-between gap-2 px-4 pt-2.5 pb-1 text-xs text-muted-foreground"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {activeSpace ? (
          <>
            <SilanSpaceSeal space={activeSpace} size="2xs" />
            <span className="truncate">
              {gt("{space} / Notes", {
                space: activeSpace.title,
                $context: "silan note side panel breadcrumb",
              })}
            </span>
          </>
        ) : (
          <span className="truncate">{gt("Notes")}</span>
        )}
      </span>
      <span className="ms-auto inline-flex shrink-0 items-center gap-1.5">
        {unreviewedCount > 0 ? (
          <span className="me-1 inline-flex items-center gap-1.5 text-silan-ochre-foreground">
            <span>
              {gt("Silan edited {count} sections", {
                count: unreviewedCount,
                $context: "silan notes review pill count",
              })}
            </span>
            <span>·</span>
            <InlineButton tone="default" onClick={onKeepAll}>
              {gt("Keep all", { $context: "silan notes review pill keep all" })}
            </InlineButton>
          </span>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("New note")}
          disabled={!canWrite}
          onClick={() => createPage()}
        >
          <PlusIcon className="size-3.5" />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Refresh notes")}
          onClick={onRefresh}
        >
          <RefreshCwIcon className="size-3.5" />
        </Button>
      </span>
    </div>
  );
}
