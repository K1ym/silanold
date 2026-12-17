import { orderedBlocks } from "../../core/block-tree.ts";
import { inlineFromText, inlinePlainText, replaceRange } from "../../core/inline-content.ts";
import type { Block, BlockMutation, BlockTree } from "../../core/types.ts";
import { markdownToBlockTree } from "./adapters.ts";
import {
  applyEditorTransaction,
  deleteAcrossBlocks,
  ordersBetween,
  type EditorTransaction,
} from "./editor-commands.ts";

export type NotesAiCommand = "rewrite" | "expand" | "summarize" | "organize";

/** An AI slash command handed to the host with the toolbar. `scope` is
 *  `block` when the line had words to work on, `note` when it was empty and
 *  the result fills it from the whole note. */
export interface NotesAiRequest {
  readonly id: string;
  readonly command: NotesAiCommand;
  readonly scope: "block" | "note";
  readonly blockId: string;
  /** What the model reads: the line's words, or the note's. */
  readonly source: string;
}

export interface RewriteRange {
  readonly blockId: string;
  readonly start: number;
  readonly end: number;
}

export interface RewriteTarget {
  readonly ranges: readonly RewriteRange[];
  /** What the ranges read when the rewrite was asked for: the lines with
   *  words, joined by `\n` — or, for `wholeBlock`, the line's words whole. */
  readonly expected: string;
  /** One line whole, its words replaced by the result — which may be several
   *  lines (a list, paragraphs) that take its place. */
  readonly wholeBlock?: boolean | undefined;
}

export type RewritePlan =
  | {
      readonly status: "ready";
      readonly transaction: EditorTransaction;
      /** Puts every touched block back as it was. */
      readonly undo: EditorTransaction;
      /** The touched blocks as the rewrite leaves them, to check before undoing. */
      readonly applied: Readonly<Record<string, string | null>>;
    }
  | { readonly status: "changed" | "missing" | "empty" };

/** What a target reads in `tree` now, as `expected` is written; null when a
 *  line it stands on is gone. */
export function rewriteTargetText(tree: BlockTree, target: RewriteTarget): string | null {
  const lines: string[] = [];
  for (const range of target.ranges) {
    const block = tree.by_id[range.blockId];
    if (!block) return null;
    const words = inlinePlainText(block.content);
    lines.push(target.wholeBlock ? words : words.slice(range.start, range.end));
  }
  return target.wholeBlock ? (lines[0] ?? "") : lines.filter(Boolean).join("\n");
}

function blockSignature(block: Block | undefined): string | null {
  if (!block) return null;
  return JSON.stringify([
    block.kind,
    block.parent_id,
    block.order,
    block.content,
    block.checked ?? null,
  ]);
}

/** Every block the transaction touches, put back as `tree` holds it — or
 *  deleted, when the transaction made it. */
export function invertTransaction(
  tree: BlockTree,
  transaction: EditorTransaction,
): EditorTransaction {
  const seen = new Set<string>();
  const mutations: BlockMutation[] = [];
  for (const mutation of transaction.mutations) {
    const id = mutation.action === "delete" ? mutation.blockId : mutation.block.id;
    if (seen.has(id)) continue;
    seen.add(id);
    const before = tree.by_id[id];
    mutations.push(
      before
        ? { action: "put", block: structuredClone(before) }
        : { action: "delete", blockId: id },
    );
  }
  return { mutations };
}

function touchedSignatures(
  tree: BlockTree,
  transaction: EditorTransaction,
): Record<string, string | null> {
  const after = applyEditorTransaction(tree, transaction);
  const signatures: Record<string, string | null> = {};
  for (const mutation of transaction.mutations) {
    const id = mutation.action === "delete" ? mutation.blockId : mutation.block.id;
    signatures[id] = blockSignature(after.by_id[id]);
  }
  return signatures;
}

/** True while every block a rewrite touched still reads as it left it. */
export function rewriteStillApplied(
  tree: BlockTree,
  applied: Readonly<Record<string, string | null>>,
): boolean {
  return Object.entries(applied).every(
    ([id, signature]) => blockSignature(tree.by_id[id]) === signature,
  );
}

function wholeBlockMutations(
  tree: BlockTree,
  block: Block,
  replacement: string,
  newId: () => string,
): BlockMutation[] {
  const fragment = markdownToBlockTree(replacement, newId);
  const roots = orderedBlocks(fragment);
  const [first, ...rest] = roots;
  if (!first) return [];
  const single = rest.length === 0 && !orderedBlocks(fragment, first.id).length;
  // One paragraph keeps the line what it is — a heading stays a heading.
  if (single && first.kind === "text") {
    return [{ action: "put", block: { ...block, content: first.content } }];
  }
  // Several lines: the first takes the line's own seat (and its children),
  // the rest follow it as siblings.
  const siblings = orderedBlocks(tree, block.parent_id);
  const next = siblings[siblings.findIndex((item) => item.id === block.id) + 1];
  const orders = ordersBetween(block.order, next?.order, rest.length);
  const placed = new Map<string, Block>([
    [first.id, { ...first, id: block.id, parent_id: block.parent_id, order: block.order }],
    ...rest.map(
      (root, index) =>
        [root.id, { ...root, parent_id: block.parent_id, order: orders[index]! }] as const,
    ),
  ]);
  return Object.values(fragment.by_id).map((item) => ({
    action: "put" as const,
    block: placed.get(item.id) ?? {
      ...item,
      parent_id: item.parent_id === first.id ? block.id : item.parent_id,
    },
  }));
}

/** The write for a confirmed rewrite — only while its target still reads as
 *  it did when asked, so a second press or a co-editor's change never writes
 *  it twice or over someone else's words. */
export function planRewrite(
  tree: BlockTree,
  target: RewriteTarget,
  replacement: string,
  options: { newId: () => string; canHaveChildren?: (block: Block) => boolean },
): RewritePlan {
  const text = replacement.trim();
  if (!text) return { status: "empty" };
  if (target.ranges.length === 0 || (target.wholeBlock && target.ranges.length !== 1)) {
    return { status: "missing" };
  }
  const current = rewriteTargetText(tree, target);
  if (current === null) return { status: "missing" };
  if (current !== target.expected) return { status: "changed" };

  let transaction: EditorTransaction | null = null;
  const [only] = target.ranges;
  if (target.ranges.length === 1 && only) {
    const block = tree.by_id[only.blockId]!;
    const mutations = target.wholeBlock
      ? wholeBlockMutations(tree, block, text, options.newId)
      : [
          {
            action: "put" as const,
            block: { ...block, content: replaceRange(block.content, only.start, only.end, text) },
          },
        ];
    transaction = mutations.length ? { mutations } : null;
  } else {
    transaction = deleteAcrossBlocks(
      tree,
      [...target.ranges],
      inlineFromText(text),
      options.canHaveChildren,
    );
  }
  if (!transaction) return { status: "missing" };
  return {
    status: "ready",
    transaction,
    undo: invertTransaction(tree, transaction),
    applied: touchedSignatures(tree, transaction),
  };
}
