import { useUi } from "@t3tools/notes/app/ui-context";
import type { NotePage } from "@t3tools/notes/core/types";
import { DatabaseViews } from "@t3tools/notes/database/DatabaseViews";
import { DatabaseRowProperties } from "@t3tools/notes/database/RowProperties";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { T, useGT } from "gt-react";
import { Maximize2Icon, Table2Icon, XIcon } from "lucide-react";
import { useEffect } from "react";

import { silanNotePageTitle } from "../../silan/notes/silanNotes.logic";
import type { silan } from "../../state/silan";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SilanNoteSidePeek({
  pages,
  editor,
  online,
  canWrite,
  onExpandFullPage,
}: {
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly editor: ReturnType<typeof silan.notes.editor>;
  readonly online: boolean;
  readonly canWrite: boolean;
  readonly onExpandFullPage: (pageId: string) => void;
}) {
  const gt = useGT();
  const { peekPageId, closePeek } = useUi();
  const peekPage = peekPageId ? pages[peekPageId] : undefined;
  const parentDatabase =
    peekPage?.parent_id && pages[peekPage.parent_id]?.kind === "database"
      ? pages[peekPage.parent_id]
      : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrate the peeked row's body on demand when opened in the drawer.
  useEffect(() => {
    if (!peekPageId || !online) return;
    void editor.readPage(peekPageId);
  }, [editor, online, peekPageId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the side peek drawer when its target page disappears or is archived.
  useEffect(() => {
    if (peekPageId && (!peekPage || peekPage.archived)) {
      closePeek();
    }
  }, [closePeek, peekPage, peekPageId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss the side peek drawer on Escape when no nested dialog holds focus.
  useEffect(() => {
    if (!peekPageId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as Element | null;
      if (target?.closest("[role='dialog'], [role='menu'], [role='listbox']")) return;
      event.preventDefault();
      closePeek();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closePeek, peekPageId]);

  if (!peekPageId || !peekPage || peekPage.archived) return null;

  const peekReadOnly = !editor.canEdit(peekPage.id) || (online && !canWrite);
  const untitledLabel = gt("Untitled");

  return (
    <aside
      data-testid="silan-note-side-peek"
      aria-label={silanNotePageTitle(peekPage, untitledLabel)}
      className="fixed inset-y-0 right-0 z-30 flex w-[min(540px,88vw)] flex-col border-l border-border/70 bg-background shadow-2xl"
    >
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt("Open full page")}
                  onClick={() => {
                    onExpandFullPage(peekPage.id);
                    closePeek();
                  }}
                />
              }
            >
              <Maximize2Icon className="size-3.5" strokeWidth={1.5} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt("Open full page")}</TooltipPopup>
          </Tooltip>
          {parentDatabase ? (
            <button
              type="button"
              onClick={() => {
                onExpandFullPage(parentDatabase.id);
                closePeek();
              }}
              className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            >
              <Table2Icon className="size-3.5 shrink-0" strokeWidth={1.5} />
              <span className="truncate">{silanNotePageTitle(parentDatabase, gt("Database"))}</span>
            </button>
          ) : null}
        </div>
        <Button size="icon-sm" variant="ghost-muted" aria-label={gt("Close")} onClick={closePeek}>
          <XIcon className="size-4" strokeWidth={1.5} />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {peekPage.kind === "database" ? (
          <DatabaseViews databaseId={peekPage.id} variant="page" readOnly={peekReadOnly} />
        ) : peekPage.body_unread ? (
          <div className="flex flex-col gap-3">
            <DatabaseRowProperties pageId={peekPage.id} readOnly={peekReadOnly} />
            <p role="status" className="py-6 text-center text-xs text-muted-foreground">
              <T>Loading notes…</T>
            </p>
          </div>
        ) : (
          <DocumentEditor
            key={`peek:${peekPage.id}`}
            page={peekPage}
            contents={false}
            readOnly={peekReadOnly}
            properties={<DatabaseRowProperties pageId={peekPage.id} readOnly={peekReadOnly} />}
          />
        )}
      </div>
    </aside>
  );
}
