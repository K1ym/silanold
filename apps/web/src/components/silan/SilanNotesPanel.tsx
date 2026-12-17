import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { silanRunForStop, type SilanActiveTool } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanWorkObjectId,
  type SilanConversationId,
  type SilanMessageId,
  type SilanNoteBlockId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanObjectRef, type SilanNoteHistoryEntry } from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { UiProvider } from "@t3tools/notes/app/ui-context";
import { WorkspaceProvider } from "@t3tools/notes/app/workspace-context";
import { pageName } from "@t3tools/notes/core/block-tree";
import type { NotePage } from "@t3tools/notes/core/types";
import { LAND_EVENT, requestLanding } from "@t3tools/notes/editor/landing";
import { newPageWrites, pagePatchWrites } from "@t3tools/notes/model/actions";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { randomUUID } from "../../lib/utils";
import {
  selectThreadRightPanelState,
  silanNotesPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { SilanNoteToc } from "../../silan/notes/SilanNoteToc";
import { buildHistoryRestoreWrites } from "../../silan/notes/silanDatabaseAndHistory.logic";
import { exportSilanNoteMarkdown } from "../../silan/notes/silanNoteExport.logic";
import { SilanNotesCompactToolbar } from "../../silan/notes/SilanNotesCompactToolbar";
import {
  extractNoteTocEntries,
  isNotePinned,
  resolveNoteEffectiveSpaceId,
  SILAN_NOTE_PINNED_PROP,
  silanNotePageTitle,
  withNotePropertyPatch,
  type SilanNotesSpaceDescriptor,
} from "../../silan/notes/silanNotes.logic";
import {
  isSilanRunTargetingNote,
  mergeRestoredSilanBlockAuthors,
  resolveSilanNoteAuthorship,
} from "../../silan/notes/silanNotesEditing.logic";
import { runSilanNoteSoftLifecycleAction } from "../../silan/notes/silanNotesGuards";
import {
  loadSilanNoteReadingFolds,
  requestSilanNoteTitleFocus,
  useSilanNotesRestoredAuthors,
  useSilanNotesReviewed,
} from "../../silan/notes/silanNotesStorage";
import { openSilanNote } from "../../silan/shell/silanNavigation";
import {
  focusSilanComposer,
  useSilanRememberedConversationId,
} from "../../silan/shell/silanShellState";
import { getSilanSpaceMonogram, useSilanSpaces } from "../../silan/spaces/silanSpacesQuery";
import { useNoteFileStore } from "../../state/noteFiles";
import { silan, silanDrafts } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { NotesSurface } from "./NotesSurface";
import { NoteDocumentWithCoEditing } from "./SilanNoteDocument";
import { SilanNoteHistoryPreview } from "./SilanNoteHistoryPreview";
import { SilanNoteSidePeek } from "./SilanNoteSidePeek";
import { NotesMainTopBar } from "./SilanNotesTopBar";
import { SilanPaper, SilanPaperCallout } from "./SilanPaper";
import { SilanWorkspacePanel } from "./SilanWorkspacePanel";

const validRef = Schema.is(SilanObjectRef);
const validId = Schema.is(SilanWorkObjectId);
const unloadGuards = new WeakSet<object>();
const foldsByEditor = new WeakMap<object, ReturnType<typeof loadSilanNoteReadingFolds>>();
const emptyRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
const emptyActiveToolsAtom = Atom.make<ReadonlyArray<SilanActiveTool>>([]);

export default function SilanNotesPanel({
  environmentId,
  explicitEnvironmentId,
  urlPageId,
  urlBlockId,
  online,
  onClose,
}: {
  environmentId: EnvironmentId;
  explicitEnvironmentId?: EnvironmentId | undefined;
  urlPageId?: SilanWorkObjectId | undefined;
  urlBlockId?: SilanNoteBlockId | undefined;
  online: boolean;
  /** Without it the notes fill the page instead of a closable side panel. */
  onClose?: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const editor = silan.notes.editor(registry, environmentId);
  const canWrite = useAtomValue(silan.notes.mutate.permissionAtom(environmentId));
  const stopRun = useAtomCommand(silan.stopRun, { reportFailure: false });
  const state = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const panel = useRightPanelStore((store) => store.silanNotesByEnvironment[environmentId]);
  const updatePanel = useRightPanelStore((store) => store.updateSilanNotesPanel);

  const spacesQuery = useSilanSpaces(online ? environmentId : null);
  const noteFileStore = useNoteFileStore(online ? environmentId : null);
  const spaceDescriptors: readonly SilanNotesSpaceDescriptor[] = spacesQuery.spaces.map(
    (space) => ({
      id: space.id,
      title: space.title,
      monogram: getSilanSpaceMonogram(space.title),
    }),
  );
  const spacesById = new Map<SilanSpaceId, SilanNotesSpaceDescriptor>(
    spaceDescriptors.map((item) => [item.id, item]),
  );

  const silanState = useAtomValue(silan.stateAtom(environmentId));
  const rememberedConvId = useSilanRememberedConversationId(environmentId);
  const activeConversation =
    (rememberedConvId
      ? silanState.conversations.find((item) => item.id === rememberedConvId)
      : undefined) ?? silanState.conversations[0];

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
  const { copyToClipboard: copyMarkdownToClipboard, isCopied: markdownCopied } = useCopyToClipboard(
    { timeout: 2000 },
  );

  const pages = Object.values(state.pages).filter((page) => !page.archived);
  const pageId = validId(panel?.pageId) ? panel.pageId : null;
  const page = pageId ? state.pages[pageId] : undefined;
  const pageSummary = pageId ? snapshot.summaries.get(pageId) : undefined;
  const reference = validRef(panel?.reference) ? panel.reference : null;
  const loadStatus = pageId ? editor.pageLoadStatus(pageId) : "idle";
  const viewportRef = useRef<HTMLDivElement>(null);
  const [activeReviewBlockId, setActiveReviewBlockId] = useState<string | null>(null);
  const [sideFocusBlockId, setSideFocusBlockId] = useState<SilanNoteBlockId | undefined>(undefined);
  const [historyPreview, setHistoryPreview] = useState<{
    readonly pageId: SilanWorkObjectId;
    readonly entry: SilanNoteHistoryEntry;
  } | null>(null);
  const activeHistoryPreview =
    historyPreview && pageId && historyPreview.pageId === pageId ? historyPreview.entry : null;

  const notesPanelRef = silanNotesPanelRef(environmentId);
  const notesRightPanelState = useRightPanelStore((store) =>
    selectThreadRightPanelState(store.byThreadKey, notesPanelRef),
  );
  const sideChatConversationId: SilanConversationId | null = (() => {
    if (!pageId) return null;
    const activeSurface = notesRightPanelState.surfaces.find(
      (surface) => surface.id === notesRightPanelState.activeSurfaceId,
    );
    if (
      activeSurface?.kind === "silan-chat" &&
      activeSurface.conversationId &&
      activeSurface.notePageId === pageId
    ) {
      return activeSurface.conversationId;
    }
    const matching = notesRightPanelState.surfaces.find(
      (surface) =>
        surface.kind === "silan-chat" &&
        surface.conversationId != null &&
        surface.notePageId === pageId,
    );
    return matching?.kind === "silan-chat" ? (matching.conversationId ?? null) : null;
  })();

  const sideChatRunsMap = useAtomValue(
    sideChatConversationId ? silan.runs(environmentId)(sideChatConversationId) : emptyRunsAtom,
  );
  const mainRunsMap = useAtomValue(
    activeConversation ? silan.runs(environmentId)(activeConversation.id) : emptyRunsAtom,
  );
  const sideChatRunningRun = silanRunForStop(sideChatRunsMap);
  const mainRunningRun = silanRunForStop(mainRunsMap);
  const hasRunActiveTools = "runActiveTools" in silan && typeof silan.runActiveTools === "function";
  const sideChatActiveTools = useAtomValue(
    sideChatConversationId && sideChatRunningRun && hasRunActiveTools
      ? silan.runActiveTools(environmentId)(sideChatConversationId)(sideChatRunningRun.id)
      : emptyActiveToolsAtom,
  );
  const mainActiveTools = useAtomValue(
    activeConversation && mainRunningRun && hasRunActiveTools
      ? silan.runActiveTools(environmentId)(activeConversation.id)(mainRunningRun.id)
      : emptyActiveToolsAtom,
  );
  const inputNoteObjectIdFor = (
    conversationId: SilanConversationId | undefined,
    run: SilanRunSummary | undefined,
  ): SilanWorkObjectId | undefined => {
    if (!conversationId || !run) return undefined;
    const message = silanState.details
      .get(conversationId)
      ?.messages.find((item) => item.id === run.inputMessageId);
    return message?.clientMetadata?.noteReference?.objectId;
  };
  const writingTarget =
    sideChatConversationId &&
    sideChatRunningRun &&
    isSilanRunTargetingNote({
      pageId,
      run: sideChatRunningRun,
      inputMessageNoteObjectId: inputNoteObjectIdFor(sideChatConversationId, sideChatRunningRun),
      activeTools: sideChatActiveTools,
      boundToPage: true,
    })
      ? { conversationId: sideChatConversationId, run: sideChatRunningRun }
      : activeConversation &&
          mainRunningRun &&
          isSilanRunTargetingNote({
            pageId,
            run: mainRunningRun,
            inputMessageNoteObjectId: inputNoteObjectIdFor(activeConversation.id, mainRunningRun),
            activeTools: mainActiveTools,
          })
        ? { conversationId: activeConversation.id, run: mainRunningRun }
        : null;

  const choosePage = useStableCallback((id: string) => {
    setActiveReviewBlockId(null);
    setSideFocusBlockId(undefined);
    if (!validId(id)) return;
    if (onClose) {
      updatePanel(environmentId, { pageId: id });
      return;
    }
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId: id,
      replace: urlPageId === id,
    });
  });

  const openBacklink = useStableCallback(
    (sourceObjectId: SilanWorkObjectId, sourceBlockId: SilanNoteBlockId) => {
      setActiveReviewBlockId(null);
      if (onClose) {
        setSideFocusBlockId(sourceBlockId);
        updatePanel(environmentId, { pageId: sourceObjectId });
        return;
      }
      void openSilanNote(navigate, {
        environmentId,
        explicitEnvironmentId,
        pageId: sourceObjectId,
        blockId: sourceBlockId,
      });
    },
  );

  const openLinkedPage = useStableCallback(
    (targetId: string, options: { readonly split: boolean }) => {
      if (!validId(targetId)) return;
      if (options.split && !onClose) {
        const targetPage = state.pages[targetId];
        useRightPanelStore.getState().openSilanNote(notesPanelRef, {
          pageId: targetId,
          ...(targetPage ? { title: pageName(targetPage) } : {}),
        });
        return;
      }
      choosePage(targetId);
    },
  );

  let folds = foldsByEditor.get(editor);
  if (!folds) {
    folds = loadSilanNoteReadingFolds(environmentId);
    foldsByEditor.set(editor, folds);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Warn before unloading an unconfirmed draft, including after the Notes panel closes.
  useEffect(() => {
    if (unloadGuards.has(editor)) return;
    unloadGuards.add(editor);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    editor.subscribe(() => {
      if (editor.getSnapshot().status === "saved") window.removeEventListener("beforeunload", warn);
      else window.addEventListener("beforeunload", warn);
    });
  }, [editor]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Request the current list when a Notes connection becomes available.
  useEffect(() => {
    if (online) void editor.list();
  }, [editor, online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the selected object on navigation, reconnect, and window focus.
  useEffect(() => {
    if (!pageId || !online) return;
    const refresh = () => {
      void editor.refresh(pageId);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [editor, pageId, online]);

  const isSidePanel = Boolean(onClose);
  const untitledLabel = gt("Untitled");
  const otherBreadcrumbLabel = gt("Other (quick notes)", {
    $context: "silan notes other section label",
  });

  const activeNoteSpaceId = pageId
    ? resolveNoteEffectiveSpaceId({
        pageId,
        pages: state.pages,
        summaries: snapshot.summaries,
        pendingSpaces: snapshot.pendingSpaces,
      })
    : null;
  const activeSpace =
    activeNoteSpaceId !== null ? (spacesById.get(activeNoteSpaceId) ?? null) : null;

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

  const tocEntries =
    page && !isSidePanel && page.kind !== "database"
      ? extractNoteTocEntries(page, untitledLabel)
      : [];

  const openNoteInChat = useStableCallback(
    (targetPageId: SilanWorkObjectId, blockIds?: readonly string[], promptText?: string) => {
      const targetPage = state.pages[targetPageId];
      const nextRef = {
        kind: "note" as const,
        objectId: targetPageId,
        ...(blockIds && blockIds.length > 0 ? { blockIds } : {}),
      };
      if (isSidePanel) {
        if (validRef(nextRef)) {
          updatePanel(environmentId, { pageId: targetPageId, reference: nextRef });
        }
        if (promptText?.trim()) {
          silanDrafts.setText(registry, environmentId, activeConversation?.id ?? null, promptText);
        }
        queueMicrotask(() => {
          focusSilanComposer();
        });
        return;
      }
      const displayTitle = targetPage
        ? silanNotePageTitle(targetPage, untitledLabel)
        : untitledLabel;
      const tabTitle = gt("Chat: {title}", {
        title: displayTitle,
        $context: "silan notes right panel chat tab title",
      });
      useRightPanelStore.getState().openSilanChat(notesPanelRef, {
        notePageId: targetPageId,
        ...(blockIds && blockIds.length > 0 ? { noteBlockIds: blockIds } : {}),
        title: tabTitle,
      });
      if (promptText?.trim()) {
        silanDrafts.setText(registry, environmentId, null, promptText);
      }
      queueMicrotask(() => {
        focusSilanComposer();
      });
    },
  );

  const toggleNotesRightPanel = useStableCallback(() => {
    const store = useRightPanelStore.getState();
    const current = selectThreadRightPanelState(store.byThreadKey, notesPanelRef);
    if (current.isOpen) {
      store.setMaximized(notesPanelRef, false);
      store.close(notesPanelRef);
      return;
    }
    if (current.surfaces.length > 0) {
      store.show(notesPanelRef);
      return;
    }
    if (pageId) {
      openNoteInChat(pageId);
      return;
    }
    store.openSilanChat(notesPanelRef, {});
  });

  const handleStepNextSilanEdit = () => {
    if (unreviewedSilanBlockIds.length === 0) return;
    const currentIndex = activeReviewBlockId
      ? unreviewedSilanBlockIds.indexOf(activeReviewBlockId)
      : -1;
    const nextId = unreviewedSilanBlockIds[(currentIndex + 1) % unreviewedSilanBlockIds.length]!;
    setActiveReviewBlockId(nextId);
    const el = viewportRef.current?.querySelector<HTMLElement>(
      `.block[data-block-id="${CSS.escape(nextId)}"]`,
    );
    if (el) {
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
    }
  };

  const handleKeepAllSilanEdits = () => {
    if (!pageId || unreviewedSilanBlockIds.length === 0) return;
    const entries = unreviewedSilanBlockIds.flatMap((blockId) => {
      const info = authorshipByBlockId.get(blockId);
      return info ? [{ blockId, revision: info.revision }] : [];
    });
    markBlocksReviewed(pageId, entries);
    setActiveReviewBlockId(null);
  };

  const handleMoveActivePageToSpace = (targetSpaceId: SilanSpaceId | null) => {
    if (!pageId || !canWrite || !online) return;
    void editor.movePagesToSpace([pageId], targetSpaceId);
  };

  const handleRestoreHistorySnapshot = (snapshot: NotePage) => {
    if (!page || !pageId || !canWrite || !online) return;
    const writes = buildHistoryRestoreWrites(page, snapshot, {
      id: environmentId,
      name: environmentId,
    });
    if (writes.length > 0) {
      editor.commit(writes);
    }
    setHistoryPreview(null);
  };

  const status = {
    saved: gt("All changes saved"),
    dirty: gt("Unsaved changes"),
    saving: gt("Saving changes…"),
    error: gt("Save failed. Your edits are still here."),
    conflict: gt("This note changed elsewhere. Your edits are still here."),
    invalid: gt("These changes could not be saved. Edit or undo changes and retry."),
  }[snapshot.status];

  const isArchivedPreview = Boolean(pageId && pageSummary && pageSummary.lifecycle !== "active");
  const hasErrorOrConflict =
    snapshot.status === "conflict" ||
    snapshot.status === "error" ||
    snapshot.status === "invalid" ||
    loadStatus === "error" ||
    Boolean(snapshot.listError);

  const body = (
    <WorkspaceProvider
      editor={editor}
      folds={folds}
      memberId={environmentId}
      files={noteFileStore}
      pageId={pageId ?? ""}
      selectPage={choosePage}
    >
      {isSidePanel ? (
        <SilanNotesCompactToolbar
          pageId={pageId}
          pages={pages.map((item) => ({
            id: item.id,
            label: silanNotePageTitle(item, untitledLabel),
          }))}
          choosePage={choosePage}
          canWrite={canWrite && online}
          onRefresh={() => {
            void editor.list();
            if (pageId) void editor.refresh(pageId);
          }}
        />
      ) : (
        <NotesMainTopBar
          environmentId={environmentId}
          explicitEnvironmentId={explicitEnvironmentId}
          pageId={pageId}
          page={page}
          pageSummary={pageSummary}
          pages={state.pages}
          summaries={snapshot.summaries}
          pendingSpaces={snapshot.pendingSpaces}
          spaces={spaceDescriptors}
          spacesById={spacesById}
          activeSpace={activeSpace}
          historyEntries={pageId ? (snapshot.history.get(pageId) ?? []) : []}
          activeHistoryRevision={activeHistoryPreview?.revision ?? null}
          onSelectHistoryRevision={(entry) =>
            setHistoryPreview(entry && pageId ? { pageId, entry } : null)
          }
          otherLabel={otherBreadcrumbLabel}
          untitledLabel={untitledLabel}
          canWrite={canWrite && online}
          unreviewedCount={unreviewedSilanBlockIds.length}
          isSilanWriting={writingTarget !== null}
          onStopSilanWriting={() => {
            if (!writingTarget) return;
            void stopRun({
              environmentId,
              input: {
                commandId: CommandId.make(randomUUID()),
                conversationId: writingTarget.conversationId,
                runId: writingTarget.run.id,
              },
            });
          }}
          onNextSilanEdit={handleStepNextSilanEdit}
          onKeepAllSilanEdits={handleKeepAllSilanEdits}
          onDiscussWithHer={() => {
            if (pageId) openNoteInChat(pageId);
          }}
          sideChatOpen={notesRightPanelState.isOpen}
          onToggleSideChat={toggleNotesRightPanel}
          onMoveToSpace={handleMoveActivePageToSpace}
          onSelectAncestor={(ancestorId) => choosePage(ancestorId)}
          onFocusTitle={() => {
            const titleEl = viewportRef.current?.querySelector<HTMLElement>(
              ".doc__title, [data-silan-note-title]",
            );
            titleEl?.focus();
          }}
          onCreateSubpage={() => {
            if (!pageId || !canWrite || !online) return;
            const author = { id: environmentId, name: environmentId };
            const { id, mutations } = newPageWrites(
              editor.getState(),
              { kind: "document", parentId: pageId, block: false },
              author,
            );
            editor.commit(mutations);
            requestSilanNoteTitleFocus(id);
            choosePage(id);
          }}
          onCreateDatabase={() => {
            if (!canWrite || !online) return;
            const author = { id: environmentId, name: environmentId };
            const { id, mutations } = newPageWrites(
              editor.getState(),
              { kind: "database", parentId: pageId, block: false },
              author,
            );
            editor.commit(mutations);
            requestSilanNoteTitleFocus(id);
            choosePage(id);
          }}
          onTogglePin={() => {
            if (!pageId || !page || !canWrite || !online) return;
            const nextPinned = !isNotePinned(page);
            editor.commit(
              pagePatchWrites(
                editor.getState(),
                pageId,
                {
                  ...(nextPinned && page.parent_id ? { parent_id: null } : {}),
                  properties: withNotePropertyPatch(page.properties, {
                    [SILAN_NOTE_PINNED_PROP]: nextPinned ? "true" : null,
                  }),
                },
                { id: environmentId, name: environmentId },
              ),
            );
          }}
          onToggleReadOnly={() => {
            if (!pageId || !pageSummary) return;
            void editor.setPageReadOnly(pageId, !pageSummary.readOnly);
          }}
          markdownCopied={markdownCopied}
          onCopyMarkdown={() => {
            if (!page) return;
            const markdown = exportSilanNoteMarkdown({
              state: editor.getState(),
              page,
              authorId: environmentId,
            });
            copyMarkdownToClipboard(markdown, undefined);
          }}
          onArchive={() => {
            if (!pageId) return;
            void runSilanNoteSoftLifecycleAction({
              editor,
              action: "archive",
              ids: [pageId],
              untitledLabel,
            }).then((ok) => {
              if (!ok || isSidePanel) return;
              void openSilanNote(navigate, {
                environmentId,
                explicitEnvironmentId,
                pageId: null,
              });
            });
          }}
          onTrash={() => {
            if (!pageId) return;
            void runSilanNoteSoftLifecycleAction({
              editor,
              action: "trash",
              ids: [pageId],
              untitledLabel,
            }).then((ok) => {
              if (!ok || isSidePanel) return;
              void openSilanNote(navigate, {
                environmentId,
                explicitEnvironmentId,
                pageId: null,
              });
            });
          }}
        />
      )}

      {isArchivedPreview && pageId ? (
        <div className="mx-auto w-full max-w-(--silan-paper-note-width) px-6 pb-2">
          <SilanPaperCallout
            role="status"
            actions={
              <Button
                size="xs"
                variant="secondary"
                disabled={!canWrite || !online}
                onClick={() => void editor.restorePages([pageId])}
              >
                {gt("Restore", { $context: "silan notes restore" })}
              </Button>
            }
          >
            <span className="text-xs text-muted-foreground">
              {pageSummary?.lifecycle === "trashed"
                ? gt("This note is in Recently deleted (read-only).")
                : gt("This note is archived (read-only).")}
            </span>
          </SilanPaperCallout>
        </div>
      ) : null}

      {hasErrorOrConflict ? (
        <div className="mx-auto w-full max-w-(--silan-paper-note-width) px-6 pb-2">
          {snapshot.status === "conflict" ? (
            <SilanPaperCallout
              tone="ochre"
              role="status"
              actions={
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!online}
                  onClick={() => void editor.reconcile()}
                >
                  <T>Keep my edits and retry</T>
                </Button>
              }
            >
              <p className="font-medium">{status}</p>
              <p className="mt-0.5 text-xs opacity-90">
                <T>
                  Keep your edits on top of the latest version. Overlapping blocks will use your
                  version.
                </T>
              </p>
            </SilanPaperCallout>
          ) : (
            <SilanPaperCallout
              tone="danger"
              role="alert"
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
                  {snapshot.listError ? (
                    <Button size="xs" variant="outline" onClick={() => void editor.list()}>
                      <T>Retry loading notes</T>
                    </Button>
                  ) : null}
                </>
              }
            >
              <span>{snapshot.status !== "saved" ? status : <T>Retry loading note</T>}</span>
            </SilanPaperCallout>
          )}
        </div>
      ) : null}

      {reference ? (
        <div className="mx-auto flex w-full max-w-(--silan-paper-note-width) items-center gap-1.5 px-6 pb-2">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              const block = reference.blockIds?.[0];
              if (block) requestLanding(reference.objectId, block);
              if (reference.objectId === pageId && block)
                window.dispatchEvent(new Event(LAND_EVENT));
              else choosePage(reference.objectId);
            }}
          >
            {reference.blockIds ? <T>Shared blocks</T> : <T>Shared note</T>}
            {state.pages[reference.objectId]?.title
              ? ` · ${state.pages[reference.objectId]?.title}`
              : null}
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
        className="relative min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-y-contain scrollbar-gutter-both"
      >
        <NotesSurface editorViewport mode={isSidePanel ? "panel" : "page"} className="min-h-full">
          <UiProvider
            dismissLabel={gt("Dismiss")}
            fileUnavailable={gt("File uploads are unavailable in Notes.")}
            pasteLinkPlaceholder={gt("Paste link", { $context: "notes link input placeholder" })}
            filterPlaceholder={gt("Filter", { $context: "notes icon filter placeholder" })}
          >
            {activeHistoryPreview && pageId ? (
              <SilanNoteHistoryPreview
                key={`${pageId}:${activeHistoryPreview.revision}`}
                environmentId={environmentId}
                pageId={pageId}
                entry={activeHistoryPreview}
                knownEntries={snapshot.history.get(pageId) ?? []}
                canRestore={Boolean(
                  canWrite && online && page && !isArchivedPreview && editor.canEdit(page.id),
                )}
                onClose={() => setHistoryPreview(null)}
                onRestore={handleRestoreHistorySnapshot}
              />
            ) : page && (!page.body_unread || page.kind === "database") ? (
              <div
                className={
                  page.kind === "database"
                    ? "relative mx-auto flex w-full max-w-300 items-start justify-center"
                    : "relative mx-auto flex w-full max-w-235 items-start justify-center"
                }
              >
                <div className="min-w-0 flex-1">
                  <NoteDocumentWithCoEditing
                    page={page}
                    pageSummary={pageSummary}
                    focusBlockId={isSidePanel ? sideFocusBlockId : urlBlockId}
                    activeSpace={activeSpace}
                    activeSpaceId={activeNoteSpaceId}
                    spaces={spaceDescriptors}
                    pages={state.pages}
                    summaries={snapshot.summaries}
                    pendingSpaces={snapshot.pendingSpaces}
                    editor={editor}
                    online={online}
                    canWrite={canWrite && online}
                    isSidePanel={isSidePanel}
                    isArchivedPreview={isArchivedPreview}
                    otherLabel={otherBreadcrumbLabel}
                    canMoveSpace={canWrite && online && !isSidePanel && !isArchivedPreview}
                    readOnly={!editor.canEdit(page.id) || (online && !canWrite)}
                    viewportRef={viewportRef}
                    blockAuthors={mergedBlockAuthors}
                    authorshipByBlockId={authorshipByBlockId}
                    activeReviewBlockId={activeReviewBlockId}
                    sourceTopicTitle={activeConversation?.title ?? null}
                    activeConversationId={activeConversation?.id}
                    environmentId={environmentId}
                    canEditPage={editor.canEdit}
                    onBlockCollapseChange={handleBlockCollapseChange}
                    onMoveToSpace={handleMoveActivePageToSpace}
                    onClearActiveReviewBlock={() => setActiveReviewBlockId(null)}
                    onKeepBlock={(blockId, rev) => {
                      markBlocksReviewed(page.id, [{ blockId, revision: rev }]);
                    }}
                    onAskSilan={(blockIds, promptText) => {
                      if (validId(page.id)) openNoteInChat(page.id, blockIds, promptText);
                    }}
                    onOpenLinkedPage={openLinkedPage}
                    onSelectBacklink={openBacklink}
                  />
                </div>
                {tocEntries.length > 0 ? (
                  <SilanNoteToc entries={tocEntries} viewportRef={viewportRef} />
                ) : null}
              </div>
            ) : (
              <SilanPaper
                width={isSidePanel ? "panel" : "note"}
                className="flex flex-col items-center gap-3 py-12 text-center"
              >
                {loadStatus === "loading" || snapshot.listing ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    <T>Loading notes…</T>
                  </p>
                ) : canWrite && online ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const author = { id: environmentId, name: environmentId };
                      const { id, mutations } = newPageWrites(
                        editor.getState(),
                        { kind: "document", parentId: null, block: false },
                        author,
                      );
                      editor.commit(mutations);
                      requestSilanNoteTitleFocus(id);
                      choosePage(id);
                    }}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>{gt("New note")}</span>
                  </Button>
                ) : null}
              </SilanPaper>
            )}
            <SilanNoteSidePeek
              pages={state.pages}
              editor={editor}
              online={online}
              canWrite={canWrite && online}
              onExpandFullPage={choosePage}
            />
          </UiProvider>
        </NotesSurface>
      </div>
    </WorkspaceProvider>
  );

  return !onClose ? (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-background">{body}</div>
  ) : (
    <SilanWorkspacePanel title={gt("Notes")} onClose={onClose}>
      {body}
    </SilanWorkspacePanel>
  );
}
