import type { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { BlockMutation, NotePage } from "@t3tools/notes/core/types";
import { msg } from "gt-react";

import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { m } from "../../i18n/messages";
import {
  buildRestoreSilanBlockMutations,
  captureSilanBlockDeleteSnapshot,
  planSilanNoteLifecycleGuard,
  type SilanNoteBlockAuthorRecord,
} from "./silanNotesEditing.logic";
import {
  clearSilanRestoredBlockAuthors,
  recordSilanRestoredBlockAuthor,
} from "./silanNotesStorage";

const SILAN_NOTE_COLLAPSE_MS = 140;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function deleteSilanAuthoredBlockWithUndo(input: {
  readonly environmentId: EnvironmentId;
  readonly page: NotePage;
  readonly blockId: string;
  readonly blockAuthor?: SilanNoteBlockAuthorRecord | undefined;
  readonly viewportElement: HTMLElement | null;
  readonly canEditPage: (pageId: string) => boolean;
  readonly applyBlockMutations: (pageId: string, mutations: BlockMutation[]) => void;
  readonly onCollapseChange?: (blockId: string, collapsing: boolean) => void;
}): boolean {
  const snapshot = captureSilanBlockDeleteSnapshot({
    page: input.page,
    blockId: input.blockId,
    blockAuthor: input.blockAuthor,
  });
  if (!snapshot) return false;

  clearSilanRestoredBlockAuthors(input.environmentId, snapshot.pageId, [snapshot.blockId]);

  const blockEl =
    input.viewportElement?.querySelector<HTMLElement>(
      `.block[data-block-id="${CSS.escape(snapshot.blockId)}"]`,
    ) ?? null;

  let settled = false;
  let deleted = false;
  let collapseTimer: ReturnType<typeof setTimeout> | undefined;

  const cleanupBlockCollapseStyle = () => {
    if (!blockEl) return;
    blockEl.removeAttribute("data-collapsed");
    blockEl.classList.remove("silan-collapse-row");
  };

  const commitDelete = () => {
    if (settled) return;
    settled = true;
    deleted = true;
    if (collapseTimer !== undefined) {
      clearTimeout(collapseTimer);
      collapseTimer = undefined;
    }
    input.applyBlockMutations(snapshot.pageId, [...snapshot.deleteMutations]);
    cleanupBlockCollapseStyle();
    input.onCollapseChange?.(snapshot.blockId, false);
  };

  if (blockEl && !prefersReducedMotion()) {
    blockEl.classList.add("silan-collapse-row");
    // Flush the 1fr resting layout before switching to 0fr so the 140ms collapse animates cleanly.
    void blockEl.offsetHeight;
    blockEl.dataset.collapsed = "true";
    input.onCollapseChange?.(snapshot.blockId, true);
    collapseTimer = setTimeout(commitDelete, SILAN_NOTE_COLLAPSE_MS);
  } else {
    commitDelete();
  }

  showSilanUndoToast({
    message: m(msg("Deleted Silan's section", { $context: "silan note authorship deleted toast" })),
    durationMs: 5_000,
    undoErrorTitle: m(
      msg("Could not restore section", { $context: "silan note authorship undo error" }),
    ),
    onUndo: () => {
      if (!deleted) {
        settled = true;
        if (collapseTimer !== undefined) {
          clearTimeout(collapseTimer);
          collapseTimer = undefined;
        }
        cleanupBlockCollapseStyle();
        input.onCollapseChange?.(snapshot.blockId, false);
        return;
      }
      if (!input.canEditPage(snapshot.pageId)) {
        throw new Error(
          m(msg("This note can no longer be edited.", { $context: "silan note undo readonly" })),
        );
      }
      if (snapshot.authorRecord) {
        recordSilanRestoredBlockAuthor(input.environmentId, snapshot.pageId, snapshot.blockId, {
          contentSignature: snapshot.contentSignature,
          authorRecord: snapshot.authorRecord,
        });
      }
      input.applyBlockMutations(snapshot.pageId, [...buildRestoreSilanBlockMutations(snapshot)]);
    },
  });

  return true;
}

export async function runSilanNoteSoftLifecycleAction(input: {
  readonly editor: SilanNotesEditor;
  readonly action: "archive" | "trash";
  readonly ids: readonly SilanWorkObjectId[];
  readonly untitledLabel: string;
  readonly onStartCollapse?: (ids: readonly SilanWorkObjectId[]) => void;
  readonly onCancelCollapse?: (ids: readonly SilanWorkObjectId[]) => void;
}): Promise<boolean> {
  const plan = planSilanNoteLifecycleGuard({
    action: input.action,
    ids: input.ids,
    pages: input.editor.getState().pages,
    summaries: input.editor.getSnapshot().summaries,
    untitledLabel: input.untitledLabel,
  });
  if (!plan || plan.guard !== "soft-undo") return false;

  input.onStartCollapse?.(plan.ids);

  const ok =
    input.action === "archive"
      ? await input.editor.archivePages(plan.ids)
      : await input.editor.trashPages(plan.ids);

  if (!ok) {
    input.onCancelCollapse?.(plan.ids);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title:
          input.action === "archive"
            ? m(msg("Could not archive note", { $context: "silan notes archive error" }))
            : m(
                msg("Could not move note to Recently deleted", {
                  $context: "silan notes trash error",
                }),
              ),
        description: m(msg("Please try again.")),
      }),
    );
    return false;
  }

  const message =
    input.action === "archive"
      ? plan.ids.length === 1
        ? m(
            msg('Archived "{title}"', {
              title: plan.titles[0]!,
              $context: "silan notes archived toast",
            }),
          )
        : m(
            msg("Archived {count} notes", {
              count: plan.ids.length,
              $context: "silan notes archived plural toast",
            }),
          )
      : plan.ids.length === 1
        ? m(
            msg('Moved "{title}" to Recently deleted', {
              title: plan.titles[0]!,
              $context: "silan notes trashed toast",
            }),
          )
        : m(
            msg("Moved {count} notes to Recently deleted", {
              count: plan.ids.length,
              $context: "silan notes trashed plural toast",
            }),
          );

  showSilanUndoToast({
    message,
    durationMs: plan.undoDurationMs,
    undoErrorTitle: m(
      msg("Could not restore note", { $context: "silan notes undo restore error" }),
    ),
    onUndo: async () => {
      for (const batch of plan.undoBatches) {
        const restored =
          batch.command === "restore"
            ? await input.editor.restorePages(batch.ids)
            : await input.editor.archivePages(batch.ids);
        if (!restored) {
          throw new Error(m(msg("Please try again.")));
        }
      }
      input.onCancelCollapse?.(plan.ids);
    },
  });

  return true;
}
