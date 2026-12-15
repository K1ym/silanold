import { useAtomValue } from "@effect/atom-react";
import { resolveSilanSurfaceGate } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { lazy, Suspense, useEffect, useRef } from "react";

import type { SilanNotesSearch } from "../../components/silan/SilanConversation.logic";
import { silanEnvironmentSelectionAtom } from "../../components/silan/SilanConversation";
import { SilanRightPanelHost } from "../../components/silan/SilanRightPanelHost";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { silanNotesPanelRef, useRightPanelStore } from "../../rightPanelStore";
import { silan } from "../../state/silan";
import { resolveSilanNotesUrlSync } from "./silanNotes.logic";
import "./silanNotes.css";

const SilanNotesPanel = lazy(() => import("../../components/silan/SilanNotesPanel"));
const SilanNotesIndexView = lazy(() => import("./SilanNotesIndexView"));
const noCapability = Atom.make(false);
const validNotePageId = Schema.is(SilanWorkObjectId);

export function SilanNotesPage({ search }: { readonly search: SilanNotesSearch }) {
  const gt = useGT();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const storePageId = useRightPanelStore((store) => {
    const candidate = environmentId ? store.silanNotesByEnvironment[environmentId]?.pageId : null;
    return validNotePageId(candidate) ? candidate : null;
  });
  const urlSyncRef = useRef<{
    environmentId: EnvironmentId | null;
    hasSyncedOnce: boolean;
    lastSyncedUrlPageId: SilanWorkObjectId | undefined;
  }>({
    environmentId: null,
    hasSyncedOnce: false,
    lastSyncedUrlPageId: undefined,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep `/notes?pageId=` authoritative with the notes panel store.
  useEffect(() => {
    if (environmentId === null) return;
    if (urlSyncRef.current.environmentId !== environmentId) {
      urlSyncRef.current = {
        environmentId,
        hasSyncedOnce: false,
        lastSyncedUrlPageId: undefined,
      };
    }
    const action = resolveSilanNotesUrlSync({
      urlPageId: search.pageId,
      storePageId,
      lastSyncedUrlPageId: urlSyncRef.current.lastSyncedUrlPageId,
      hasSyncedOnce: urlSyncRef.current.hasSyncedOnce,
    });
    urlSyncRef.current = {
      environmentId,
      hasSyncedOnce: true,
      lastSyncedUrlPageId: search.pageId,
    };
    if (action.kind === "sync-store") {
      useRightPanelStore.getState().updateSilanNotesPanel(environmentId, { pageId: action.pageId });
    }
  }, [environmentId, search.pageId, storePageId]);
  const notesSupported = useAtomValue(
    environmentId === null ? noCapability : silan.notesCapability(environmentId),
  );
  const gate = resolveSilanSurfaceGate(selection, notesSupported);
  const message =
    gate === "select-environment"
      ? gt("Choose a computer for Silan.", { $context: "silan notes select computer" })
      : gate === "connecting"
        ? gt("Connecting to Silan…")
        : gate === "no-computer"
          ? gt("No computer connected", { $context: "silan unconnected capsule" })
          : gate === "unavailable"
            ? gt("Notes are not available on this computer.", {
                $context: "silan notes computer unavailable",
              })
            : null;

  const notesPanelRef = environmentId !== null ? silanNotesPanelRef(environmentId) : null;

  return (
    <>
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        {message === null && environmentId !== null ? (
          <Suspense fallback={null}>
            {search.pageId === undefined ? (
              <SilanNotesIndexView
                key={environmentId}
                environmentId={environmentId}
                explicitEnvironmentId={search.environmentId}
                online={selection.status === "ready"}
              />
            ) : (
              <SilanNotesPanel
                key={environmentId}
                environmentId={environmentId}
                explicitEnvironmentId={search.environmentId}
                urlPageId={search.pageId}
                urlBlockId={search.blockId}
                online={selection.status === "ready"}
              />
            )}
          </Suspense>
        ) : (
          <>
            <WorkspacePageHeader electron={isElectron}>
              <h1 className="min-w-0 truncate text-sm font-medium">{gt("Notes")}</h1>
            </WorkspacePageHeader>
            <div className="flex flex-1 items-center justify-center overflow-auto scrollbar-gutter-both">
              <p className="px-6 text-center text-sm text-muted-foreground">{message}</p>
            </div>
          </>
        )}
      </SidebarInset>

      {message === null && environmentId !== null && notesPanelRef !== null ? (
        <SilanRightPanelHost
          hostRef={notesPanelRef}
          environmentId={environmentId}
          project={null}
          backLabel={gt("Back to note", { $context: "silan notes mobile side chat back" })}
          silanChatAvailable={selection.status === "ready"}
          onAddSilanChat={() => {
            const currentPageId =
              useRightPanelStore.getState().silanNotesByEnvironment[environmentId]?.pageId ??
              undefined;
            useRightPanelStore
              .getState()
              .openSilanChat(notesPanelRef, currentPageId ? { notePageId: currentPageId } : {});
          }}
        />
      ) : null}
    </>
  );
}
