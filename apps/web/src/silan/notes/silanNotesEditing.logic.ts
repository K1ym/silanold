import type { SilanBotId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type {
  SilanNoteBlockChanges,
  SilanNoteBlockData,
  SilanNotePage,
} from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanNoteLiveBlock } from "@t3tools/client-runtime/state/silanNotes";
import { inlinePlainText } from "@t3tools/notes/core/inline-content";
import { orderedBlocks } from "@t3tools/notes/core/block-tree";
import { documentOrder, ordersBetween } from "@t3tools/notes/editor/editor-commands";
import type { Block, BlockMutation, NotePage } from "@t3tools/notes/core/types";

export interface SilanNoteBlockAuthorship {
  readonly blockId: string;
  readonly kind: "client" | "silan" | "bot";
  readonly revision: number;
  readonly unreviewed: boolean;
  readonly botId?: SilanBotId;
  readonly botName?: string;
  readonly updatedAt?: string;
}

export type SilanNoteBlockAuthorRecord = Pick<
  SilanNoteLiveBlock,
  "revision" | "createdBy" | "updatedBy" | "botAuthorId"
>;

export interface SilanRestoredBlockAuthorEntry {
  readonly contentSignature: string;
  readonly authorRecord: SilanNoteBlockAuthorRecord;
}

interface SilanBlockDeleteSnapshot {
  readonly pageId: string;
  readonly blockId: string;
  readonly strategy: "delete" | "clear";
  readonly block: Block;
  readonly contentSignature: string;
  readonly authorRecord: SilanNoteBlockAuthorRecord | null;
  readonly deleteMutations: readonly BlockMutation[];
}

function cloneBlock(block: Block): Block {
  return JSON.parse(JSON.stringify(block)) as Block;
}

function computeSilanBlockContentSignature(block: Block): string {
  return JSON.stringify({
    kind: block.kind,
    content: block.content,
    checked: block.checked ?? null,
    language: block.language ?? null,
    table: block.table ?? null,
    file: block.file ?? null,
    icon: block.icon ?? null,
    color: block.color ?? null,
  });
}

export function captureSilanBlockDeleteSnapshot(input: {
  readonly page: NotePage;
  readonly blockId: string;
  readonly blockAuthor?: SilanNoteBlockAuthorRecord | undefined;
}): SilanBlockDeleteSnapshot | null {
  const target = input.page.block_tree.by_id[input.blockId];
  if (!target) return null;
  const cloned = cloneBlock(target);
  const hasChild = Object.values(input.page.block_tree.by_id).some(
    (candidate) => candidate.parent_id === input.blockId,
  );
  const strategy: "delete" | "clear" =
    !hasChild && Object.keys(input.page.block_tree.by_id).length > 1 ? "delete" : "clear";
  const deleteMutations: readonly BlockMutation[] =
    strategy === "delete"
      ? [{ action: "delete", blockId: input.blockId }]
      : [{ action: "put", block: { ...cloneBlock(target), content: [] } }];
  const authorRecord: SilanNoteBlockAuthorRecord | null = input.blockAuthor
    ? {
        revision: input.blockAuthor.revision,
        createdBy: { ...input.blockAuthor.createdBy },
        updatedBy: { ...input.blockAuthor.updatedBy },
        ...(input.blockAuthor.botAuthorId !== undefined
          ? { botAuthorId: input.blockAuthor.botAuthorId }
          : {}),
      }
    : null;
  return {
    pageId: input.page.id,
    blockId: input.blockId,
    strategy,
    block: cloned,
    contentSignature: computeSilanBlockContentSignature(cloned),
    authorRecord,
    deleteMutations,
  };
}

export function buildRestoreSilanBlockMutations(
  snapshot: SilanBlockDeleteSnapshot,
): readonly BlockMutation[] {
  return [{ action: "put", block: cloneBlock(snapshot.block) }];
}

export function mergeRestoredSilanBlockAuthors(input: {
  readonly page: NotePage | undefined;
  readonly blockAuthors: ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined;
  readonly restoredAuthors: Readonly<Record<string, SilanRestoredBlockAuthorEntry>> | undefined;
}): ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined {
  if (!input.page || !input.restoredAuthors) return input.blockAuthors;
  const entries = Object.entries(input.restoredAuthors);
  if (entries.length === 0) return input.blockAuthors;

  let merged: Map<string, SilanNoteBlockAuthorRecord> | null = null;
  for (const [blockId, restored] of entries) {
    const liveBlock = input.page.block_tree.by_id[blockId];
    if (!liveBlock) continue;
    if (computeSilanBlockContentSignature(liveBlock) !== restored.contentSignature) continue;
    const liveAuthor = input.blockAuthors?.get(blockId);
    if (
      liveAuthor &&
      liveAuthor.revision > restored.authorRecord.revision &&
      (liveAuthor.updatedBy.actor === "silan" || liveAuthor.botAuthorId !== undefined)
    ) {
      continue;
    }
    if (merged === null) {
      merged = new Map(input.blockAuthors);
    }
    merged.set(blockId, restored.authorRecord);
  }
  return merged ?? input.blockAuthors;
}

export function resolveSilanNoteAuthorship(input: {
  readonly page: NotePage | undefined;
  readonly summary: SilanNotePage | undefined;
  readonly blockAuthors: ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined;
  readonly reviewedByBlockId: Readonly<Record<string, number>> | undefined;
  readonly botNamesById: ReadonlyMap<SilanBotId, string>;
}): {
  readonly byBlockId: ReadonlyMap<string, SilanNoteBlockAuthorship>;
  readonly unreviewedSilanBlockIds: readonly string[];
} {
  const byBlockId = new Map<string, SilanNoteBlockAuthorship>();
  const unreviewedSilanBlockIds: string[] = [];
  if (!input.page || !input.blockAuthors) {
    return { byBlockId, unreviewedSilanBlockIds };
  }

  const orderedIds: string[] = [];
  const collectOrder = (parentId: string | null) => {
    for (const block of orderedBlocks(input.page!.block_tree, parentId)) {
      orderedIds.push(block.id);
      collectOrder(block.id);
    }
  };
  collectOrder(null);

  const isSubstantiveBlock = (block: NotePage["block_tree"]["by_id"][string] | undefined) =>
    Boolean(
      block &&
      (block.kind === "divider" ||
        block.kind === "table" ||
        inlinePlainText(block.content).trim().length > 0),
    );

  let initialSilanRevision = 0;
  if (input.summary?.createdBy.actor === "silan") {
    let hasSubstantiveRev1Block = false;
    let hasRev2SilanCreatedBlock = false;
    for (const blockId of orderedIds) {
      const block = input.page.block_tree.by_id[blockId];
      const meta = input.blockAuthors.get(blockId);
      if (!isSubstantiveBlock(block) || !meta) continue;
      if (meta.revision === 1) hasSubstantiveRev1Block = true;
      if (meta.revision === 2 && meta.createdBy.actor === "silan") {
        hasRev2SilanCreatedBlock = true;
      }
    }
    initialSilanRevision =
      !hasSubstantiveRev1Block && (hasRev2SilanCreatedBlock || input.summary.revision === 2)
        ? 2
        : 1;
  }

  for (const blockId of orderedIds) {
    const block = input.page.block_tree.by_id[blockId];
    const meta = input.blockAuthors.get(blockId);
    if (!isSubstantiveBlock(block) || !meta) continue;

    if (meta.botAuthorId !== undefined) {
      const botName = input.botNamesById.get(meta.botAuthorId);
      byBlockId.set(blockId, {
        blockId,
        kind: "bot",
        revision: meta.revision,
        unreviewed: false,
        botId: meta.botAuthorId,
        ...(botName ? { botName } : {}),
        ...(input.summary ? { updatedAt: input.summary.updatedAt } : {}),
      });
      continue;
    }

    if (meta.updatedBy.actor === "silan") {
      const isInitialSilanContent =
        initialSilanRevision > 0 &&
        meta.createdBy.actor === "silan" &&
        meta.revision <= initialSilanRevision;
      const reviewedRev = input.reviewedByBlockId?.[blockId] ?? 0;
      const unreviewed = !isInitialSilanContent && meta.revision > reviewedRev;
      byBlockId.set(blockId, {
        blockId,
        kind: "silan",
        revision: meta.revision,
        unreviewed,
        ...(input.summary ? { updatedAt: input.summary.updatedAt } : {}),
      });
      if (unreviewed) {
        unreviewedSilanBlockIds.push(blockId);
      }
      continue;
    }

    byBlockId.set(blockId, {
      blockId,
      kind: "client",
      revision: meta.revision,
      unreviewed: false,
    });
  }

  return { byBlockId, unreviewedSilanBlockIds };
}

export function computeSelectionToolbarPosition(input: {
  readonly anchor: { readonly left: number; readonly top: number; readonly bottom: number };
  readonly width: number;
  readonly height: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly gap?: number;
  readonly margin?: number;
}): { readonly left: number; readonly top: number; readonly placement: "above" | "below" } {
  const gap = input.gap ?? 8;
  const margin = input.margin ?? 12;
  const left = Math.max(
    margin,
    Math.min(input.anchor.left, input.viewportWidth - input.width - margin),
  );
  const fitsAbove = input.anchor.top - input.height - gap >= margin;
  const fitsBelow = input.anchor.bottom + gap + input.height <= input.viewportHeight - margin;
  const spaceAbove = input.anchor.top - margin;
  const spaceBelow = input.viewportHeight - input.anchor.bottom - margin;
  const placement: "above" | "below" = fitsAbove
    ? "above"
    : fitsBelow
      ? "below"
      : spaceBelow >= spaceAbove
        ? "below"
        : "above";
  const top =
    placement === "below"
      ? Math.min(input.viewportHeight - input.height - margin, input.anchor.bottom + gap)
      : Math.max(margin, input.anchor.top - input.height - gap);
  return { left, top, placement };
}

const SILAN_NOTE_WRITE_TOOLS = new Set([
  "appendToNote",
  "replaceNoteMarkdown",
  "updateNote",
  "moveNote",
  "setNoteLifecycle",
  "updateNoteBlocks",
  "deleteNoteBlocks",
  "moveNoteBlocks",
]);

/**
 * True only when an active run is actually working on `pageId` (via its input note
 * reference, active note-write tool, recorded note activity, or a side chat bound to
 * this page), so unrelated chat runs never trigger "She's writing" on Notes.
 */
export function isSilanRunTargetingNote(input: {
  readonly pageId: SilanWorkObjectId | null;
  readonly run: Pick<SilanRunSummary, "status" | "steering" | "activity"> | undefined;
  readonly inputMessageNoteObjectId?: SilanWorkObjectId | null | undefined;
  readonly activeTools?:
    | ReadonlyArray<{ readonly tool: string; readonly target?: string }>
    | undefined;
  readonly boundToPage?: boolean | undefined;
}): boolean {
  if (!input.pageId || !input.run) return false;
  const active =
    input.run.status === "running" ||
    (input.run.status === "queued" && input.run.steering !== "pending");
  if (!active) return false;
  if (input.inputMessageNoteObjectId === input.pageId) return true;
  if (
    input.activeTools?.some(
      (tool) => SILAN_NOTE_WRITE_TOOLS.has(tool.tool) && tool.target === input.pageId,
    )
  ) {
    return true;
  }
  if (
    input.run.activity?.some(
      (entry) =>
        (entry.kind === "note" && entry.objectId === input.pageId) ||
        (entry.kind === "tool" &&
          SILAN_NOTE_WRITE_TOOLS.has(entry.tool) &&
          entry.target === input.pageId),
    )
  ) {
    return true;
  }
  return Boolean(input.boundToPage && input.inputMessageNoteObjectId == null);
}

export type SilanSelectionRewritePreset = "tighten" | "tone" | "custom";

/** Wire changes for a chat reply replacing its anchored excerpt in place:
 *  the anchored blocks are deleted, the reply blocks take the first anchored
 *  block's seat, and orphaned children re-home under the last inserted block. */
export function computeInPlaceWritebackBlockChanges(input: {
  readonly tree: NotePage["block_tree"];
  readonly blockIds: readonly string[];
  readonly fragment: NotePage["block_tree"];
}): SilanNoteBlockChanges | null {
  const doomed = new Set(input.blockIds);
  const ordered = documentOrder(input.tree).filter((block) => doomed.has(block.id));
  const firstDoomed = ordered[0];
  if (!firstDoomed) return null;

  const roots = orderedBlocks(input.fragment);
  if (roots.length === 0) return null;

  const parentId = firstDoomed.parent_id;
  const siblings = orderedBlocks(input.tree, parentId);
  const anchorIndex = siblings.findIndex((block) => block.id === firstDoomed.id);
  if (anchorIndex < 0) return null;
  const left = siblings.slice(0, anchorIndex).findLast((block) => !doomed.has(block.id));
  const right = siblings.slice(anchorIndex + 1).find((block) => !doomed.has(block.id));

  const orders = ordersBetween(left?.order, right?.order, roots.length);
  const placed = new Map(
    roots.map((root, index) => [root.id, { ...root, parent_id: parentId, order: orders[index]! }]),
  );
  const puts = Object.values(input.fragment.by_id).map((block) => placed.get(block.id) ?? block);

  // Children of a replaced block keep their content and move under the last
  // inserted block rather than dangling beneath a deleted parent.
  const orphanRoots = Object.values(input.tree.by_id)
    .filter(
      (block) => block.parent_id !== null && doomed.has(block.parent_id) && !doomed.has(block.id),
    )
    .sort((leftBlock, rightBlock) => leftBlock.order - rightBlock.order);
  const orphanHost = placed.get(roots[roots.length - 1]!.id)!;
  const orphanOrders = ordersBetween(undefined, undefined, orphanRoots.length);

  const write = (block: (typeof puts)[number]) => ({
    action: "put" as const,
    block: JSON.parse(JSON.stringify(block)) as SilanNoteBlockData,
  });
  return [
    ...ordered.map((block) => ({ action: "delete" as const, blockId: block.id })),
    ...puts.map(write),
    ...orphanRoots.map((block, index) =>
      write({ ...block, parent_id: orphanHost.id, order: orphanOrders[index]! }),
    ),
  ];
}

export type SilanNoteLifecycleAction = "archive" | "trash" | "permanentlyDelete";

export interface SilanNoteLifecycleGuardPlan {
  readonly action: SilanNoteLifecycleAction;
  readonly guard: "soft-undo" | "confirm-dialog";
  readonly ids: readonly SilanWorkObjectId[];
  readonly titles: readonly string[];
  readonly undoDurationMs: number;
  readonly undoBatches: ReadonlyArray<{
    readonly command: "restore" | "archive";
    readonly ids: readonly SilanWorkObjectId[];
  }>;
}

const NOTE_LIFECYCLE_UNDO_DURATION_MS = 5_000;

export function planSilanNoteLifecycleGuard(input: {
  readonly action: SilanNoteLifecycleAction;
  readonly ids: readonly SilanWorkObjectId[];
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries: ReadonlyMap<SilanWorkObjectId, Pick<SilanNotePage, "title" | "lifecycle">>;
  readonly untitledLabel: string;
}): SilanNoteLifecycleGuardPlan | null {
  const uniqueIds = [...new Set(input.ids)];
  const actionableIds: SilanWorkObjectId[] = [];
  const titles: string[] = [];
  const restoreIds: SilanWorkObjectId[] = [];
  const rearchiveIds: SilanWorkObjectId[] = [];

  for (const id of uniqueIds) {
    const page = input.pages[id];
    const summary = input.summaries.get(id);
    const currentLifecycle = summary?.lifecycle ?? (page?.archived ? "archived" : "active");
    if (input.action === "archive" && currentLifecycle === "archived") continue;
    if (input.action === "trash" && currentLifecycle === "trashed") continue;
    actionableIds.push(id);
    const resolvedTitle = page?.title.trim() || summary?.title.trim() || input.untitledLabel;
    titles.push(resolvedTitle);
    if (input.action === "archive") {
      restoreIds.push(id);
    } else if (input.action === "trash") {
      if (currentLifecycle === "archived") {
        rearchiveIds.push(id);
      } else {
        restoreIds.push(id);
      }
    }
  }

  if (actionableIds.length === 0) return null;

  if (input.action === "permanentlyDelete") {
    return {
      action: "permanentlyDelete",
      guard: "confirm-dialog",
      ids: actionableIds,
      titles,
      undoDurationMs: 0,
      undoBatches: [],
    };
  }

  const undoBatches: Array<{
    readonly command: "restore" | "archive";
    readonly ids: readonly SilanWorkObjectId[];
  }> = [];
  if (restoreIds.length > 0) undoBatches.push({ command: "restore", ids: restoreIds });
  if (rearchiveIds.length > 0) undoBatches.push({ command: "archive", ids: rearchiveIds });

  return {
    action: input.action,
    guard: "soft-undo",
    ids: actionableIds,
    titles,
    undoDurationMs: NOTE_LIFECYCLE_UNDO_DURATION_MS,
    undoBatches,
  };
}
