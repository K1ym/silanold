import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import {
  SilanWorkObjectId,
  type SilanConversationForkOrigin,
  type SilanConversationId,
  type SilanMessageId,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanObjectRef,
  type SilanNoteBlockChanges,
  type SilanNoteBlockData,
} from "@t3tools/contracts/silan/notes";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { pageName } from "@t3tools/notes/core/block-tree";
import { createId } from "@t3tools/notes/core/ids";
import { markdownToBlockTree } from "@t3tools/notes/editor/adapters";
import { appendFragment } from "@t3tools/notes/editor/editor-commands";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { FileTextIcon } from "lucide-react";
import { useContext, useRef, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { randomUUID } from "../../lib/utils";
import { type SilanChatSurface, useRightPanelStore } from "../../rightPanelStore";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanForkOriginRow } from "../../silan/chat/SilanForkOriginRow";
import {
  computeInPlaceWritebackBlockChanges,
  resolveNoteEffectiveSpaceId,
} from "../../silan/notes/silanNotes.logic";
import { useSilanSpacesState } from "../../silan/spaces";
import { createChatCanvasStore } from "../chat/canvasStore";
import { PopoverCreateHandle } from "../ui/popover";
import { SilanEnvironmentView, silanEnvironmentSelectionAtom } from "./SilanConversation";

const validObjectRef = Schema.is(SilanObjectRef);
const validWorkObjectId = Schema.is(SilanWorkObjectId);

export default function SilanChatSurfacePanel({
  hostRef,
  environmentId,
  surface,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly surface: SilanChatSurface;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const selection = useAtomValue(silanEnvironmentSelectionAtom(environmentId));
  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const understandingSupported = useAtomValue(silan.understandingCapability(environmentId));
  const notesSupported = useAtomValue(silan.notesCapability(environmentId));
  const canWriteNotes = useAtomValue(silan.notes.mutate.permissionAtom(environmentId));
  const applyRewrite = useAtomCommand(silan.notes.applyRewrite, { reportFailure: false });
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const allBots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];
  const silanEnvState = useAtomValue(silan.stateAtom(environmentId));
  const { spaces: envSpaces } = useSilanSpacesState(environmentId);
  const envSpacesById = new Map(envSpaces.map((sp) => [sp.id, sp] as const));
  const currentConversation = surface.conversationId
    ? (silanEnvState.details.get(surface.conversationId)?.conversation ??
      silanEnvState.conversations.find((c) => c.id === surface.conversationId) ??
      null)
    : null;
  const forkSourceId = currentConversation?.forkedFrom?.conversationId ?? null;
  const cachedForkSourceConversation = forkSourceId
    ? (silanEnvState.details.get(forkSourceId)?.conversation ??
      silanEnvState.conversations.find((c) => c.id === forkSourceId) ??
      null)
    : null;

  const editor = silan.notes.editor(registry, environmentId);
  const workspace = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const notesPanel = useRightPanelStore((store) => store.silanNotesByEnvironment[environmentId]);

  const [canvasStore] = useState(() => createChatCanvasStore());
  const [topicDetailsPopoverHandle] = useState(() => PopoverCreateHandle());
  const topicDetailsAnchorRef = useRef<Element | null>(null);
  const [writePlacement, setWritePlacement] = useState<"replace" | "append">("replace");
  const [writeFailed, setWriteFailed] = useState(false);
  const [focusOrigin, setFocusOrigin] = useState<{
    readonly conversationId: SilanConversationId;
    readonly focusMessageId?: SilanMessageId;
    readonly focusRunId?: SilanRunId;
  } | null>(null);

  const hasBlockSelection = Boolean(surface.noteBlockIds && surface.noteBlockIds.length > 0);
  const boundPageId =
    surface.notePageId && validWorkObjectId(surface.notePageId) ? surface.notePageId : null;
  const followPageId =
    notesPanel?.pageId && validWorkObjectId(notesPanel.pageId) ? notesPanel.pageId : null;
  // Locked on an excerpt: the capsule keeps its anchor no matter where the notes
  // panel wanders. Otherwise it follows the panel's current page until cleared.
  const contextPageId = boundPageId
    ? hasBlockSelection
      ? boundPageId
      : (followPageId ?? boundPageId)
    : null;
  const fallbackPageId =
    notesPanel?.pageId && validWorkObjectId(notesPanel.pageId) ? notesPanel.pageId : null;
  const targetWritePageId = contextPageId ?? fallbackPageId;
  const contextPage = contextPageId ? workspace.pages[contextPageId] : undefined;
  const contextTitle = (contextPage ? pageName(contextPage).trim() : "") || gt("Untitled");

  const draftSpaceId = contextPageId
    ? resolveNoteEffectiveSpaceId({
        pageId: contextPageId,
        pages: workspace.pages,
        summaries: snapshot.summaries,
        pendingSpaces: snapshot.pendingSpaces,
      })
    : null;

  const noteReference: SilanObjectRef | null = (() => {
    if (!contextPageId) return null;
    const candidate = {
      kind: "note" as const,
      objectId: contextPageId,
      ...(hasBlockSelection ? { blockIds: surface.noteBlockIds } : {}),
    };
    return validObjectRef(candidate) ? candidate : null;
  })();

  const handleSelectConversation = useStableCallback(
    async (_envId: EnvironmentId, nextConversationId?: SilanConversationId) => {
      if (!nextConversationId) return;
      setFocusOrigin(null);
      useRightPanelStore
        .getState()
        .bindSilanChatConversation(hostRef, surface.id, nextConversationId);
    },
  );

  const handleNavigateToForkOrigin = useStableCallback((origin: SilanConversationForkOrigin) => {
    const sourceTitle =
      cachedForkSourceConversation?.title ?? currentConversation?.forkOriginSummary?.title;
    setFocusOrigin({
      conversationId: origin.conversationId,
      ...(origin.messageId === undefined ? {} : { focusMessageId: origin.messageId }),
      ...(origin.runId === undefined ? {} : { focusRunId: origin.runId }),
    });
    useRightPanelStore
      .getState()
      .bindSilanChatConversation(
        hostRef,
        surface.id,
        origin.conversationId,
        sourceTitle ?? undefined,
      );
  });

  const handleWriteReplyToNote = useStableCallback(async (markdown: string): Promise<boolean> => {
    if (!targetWritePageId || !canWriteNotes) return false;
    const targetPage = editor.getState().pages[targetWritePageId];
    if (!targetPage || targetPage.archived || !editor.canEdit(targetWritePageId)) return false;
    const fragment = markdownToBlockTree(markdown, () => createId("block"));
    if (Object.keys(fragment.by_id).length === 0) return false;
    const expectedRevision = editor.getSnapshot().summaries.get(targetWritePageId)?.revision;
    if (expectedRevision === undefined) return false;
    const anchoredIds =
      hasBlockSelection && writePlacement === "replace" ? (surface.noteBlockIds ?? []) : [];
    const blocks = anchoredIds.length
      ? computeInPlaceWritebackBlockChanges({
          tree: targetPage.block_tree,
          blockIds: anchoredIds,
          fragment,
        })
      : appendFragment(targetPage.block_tree, fragment).map((mutation) =>
          mutation.action === "delete"
            ? mutation
            : {
                action: "put" as const,
                block: JSON.parse(JSON.stringify(mutation.block)) as SilanNoteBlockData,
              },
        );
    if (!blocks || blocks.length === 0) return false;
    setWriteFailed(false);
    const result = await applyRewrite({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        objectId: targetWritePageId,
        expectedRevision,
        blocks: [blocks[0]!, ...blocks.slice(1)] as [
          SilanNoteBlockChanges[number],
          ...SilanNoteBlockChanges,
        ],
      },
    });
    if (result._tag === "Success") {
      setWriteFailed(false);
      useRightPanelStore.getState().updateSilanNotesPanel(environmentId, {
        pageId: targetWritePageId,
      });
      return true;
    }
    if (!isAtomCommandInterrupted(result)) setWriteFailed(true);
    return false;
  });

  const targetWritePage = targetWritePageId ? workspace.pages[targetWritePageId] : undefined;
  const canWriteToActiveNote = Boolean(
    targetWritePageId &&
    targetWritePage &&
    !targetWritePage.archived &&
    canWriteNotes &&
    editor.canEdit(targetWritePageId),
  );

  return (
    <div
      data-testid="silan-chat-surface"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {contextPageId ? (
        <div
          data-testid="silan-chat-note-context-bar"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-1.5"
        >
          <button
            type="button"
            onClick={() => {
              useRightPanelStore.getState().updateSilanNotesPanel(environmentId, {
                pageId: contextPageId,
              });
            }}
            className="inline-flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md bg-silan-mist px-2 text-xs leading-4 text-foreground ring-1 ring-border/75 ring-inset outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <FileTextIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate">
              {hasBlockSelection
                ? gt("{title} · Selected excerpt", {
                    title: contextTitle,
                    $context: "silan side chat note selection context chip",
                  })
                : contextTitle}
            </span>
          </button>
          <span className="inline-flex shrink-0 items-center gap-1.5">
            {hasBlockSelection && canWriteToActiveNote ? (
              <span
                data-testid="silan-chat-write-placement"
                className="inline-flex items-center rounded-md bg-muted p-0.5 text-2xs leading-3.75 text-muted-foreground"
              >
                <button
                  type="button"
                  aria-pressed={writePlacement === "replace"}
                  onClick={() => setWritePlacement("replace")}
                  className={
                    writePlacement === "replace"
                      ? "cursor-pointer rounded px-1.5 py-0.5 text-foreground bg-popover"
                      : "cursor-pointer rounded px-1.5 py-0.5 hover:text-foreground"
                  }
                >
                  {gt("In place", { $context: "silan side chat writeback placement" })}
                </button>
                <button
                  type="button"
                  aria-pressed={writePlacement === "append"}
                  onClick={() => setWritePlacement("append")}
                  className={
                    writePlacement === "append"
                      ? "cursor-pointer rounded px-1.5 py-0.5 text-foreground bg-popover"
                      : "cursor-pointer rounded px-1.5 py-0.5 hover:text-foreground"
                  }
                >
                  {gt("At end", { $context: "silan side chat writeback placement" })}
                </button>
              </span>
            ) : null}
            <button
              type="button"
              onClick={() =>
                useRightPanelStore.getState().clearSilanChatNoteContext(hostRef, surface.id)
              }
              className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-2xs leading-3.75 text-muted-foreground outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {gt("Clear", { $context: "silan side chat clear note context" })}
            </button>
          </span>
        </div>
      ) : null}
      {writeFailed ? (
        <div
          role="status"
          className="shrink-0 border-b border-border/70 px-3 py-1 text-2xs leading-4 text-muted-foreground"
        >
          {gt("The write did not go through. Try again.", {
            $context: "silan side chat write to note failed",
          })}
        </div>
      ) : null}

      {currentConversation?.forkedFrom ? (
        <SilanForkOriginRow
          conversation={currentConversation}
          cachedSourceConversation={cachedForkSourceConversation}
          spacesById={envSpacesById}
          onNavigateToOrigin={handleNavigateToForkOrigin}
        />
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {selection.status !== "select-environment" ? (
          <SilanEnvironmentView
            selection={selection}
            environmentId={environmentId}
            conversationId={surface.conversationId ?? null}
            focusMessageId={
              focusOrigin !== null && focusOrigin.conversationId === surface.conversationId
                ? focusOrigin.focusMessageId
                : undefined
            }
            focusRunId={
              focusOrigin !== null && focusOrigin.conversationId === surface.conversationId
                ? focusOrigin.focusRunId
                : undefined
            }
            draftSpaceId={draftSpaceId}
            hostRef={hostRef}
            canvasStore={canvasStore}
            topicDetailsAnchorRef={topicDetailsAnchorRef}
            topicDetailsPopoverHandle={topicDetailsPopoverHandle}
            detailsCardMode="popover"
            forceDetailsPopover
            select={handleSelectConversation}
            memorySupported={memorySupported}
            understandingSupported={understandingSupported}
            notesSupported={notesSupported}
            noteReference={noteReference}
            pinnedNoteId={null}
            onOpenNotes={(pageId) => {
              if (pageId) {
                useRightPanelStore.getState().updateSilanNotesPanel(environmentId, { pageId });
              }
            }}
            onOpenWorkInPanel={() => {}}
            topicBots={[]}
            allBots={allBots}
            activeGroup={null}
            embeddedInPanel
            onWriteReplyToNote={canWriteToActiveNote ? handleWriteReplyToNote : undefined}
          />
        ) : null}
      </div>
    </div>
  );
}
