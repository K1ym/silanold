/* oxlint-disable react/exhaustive-effect-dependencies, react/immutability, react/refs -- The toolbar listens to native selection using refs to the latest editor state. */
import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  applyMarkToRange,
  inlinePlainText,
  rangeColor,
  rangeHasMark,
  rangeLink,
  type ToggleableMark,
} from "../../core/inline-content.ts";
import type { BlockMutation, BlockTree } from "../../core/types.ts";
import { updateBlockContent, type EditorTransaction } from "./editor-commands.ts";
import type { FormatState } from "./FormatToolbar.tsx";
import {
  editableWithin,
  rowsWithin,
  selectedBlockRanges,
  selectionRect,
  type BlockTextRange,
  type PendingTextSelection,
} from "./selection.ts";
import { MARKS } from "./marks.ts";

/** What the format toolbar needs of the editor. */
interface FormatContext {
  readOnly: boolean;
  tree: BlockTree;
  blocksRef: RefObject<HTMLDivElement | null>;
  /** A press still down: the toolbar waits for the release. */
  pointerDown: RefObject<boolean>;
  pendingTextSelection: RefObject<PendingTextSelection | null>;
  /** The lines selected as lines, in reading order. */
  selectedLines: readonly string[];
  format: FormatState | null;
  setFormat: Dispatch<SetStateAction<FormatState | null>>;
  execute(change: EditorTransaction | null): void;
}

/** Notion's toolbar over selected text: where it stands and what the text
 *  already is (bold, a link, a colour), kept up as the selection moves, and
 *  the marks it puts on the text — across blocks, the selection kept. */
export function useFormatToolbar({
  readOnly,
  tree,
  blocksRef,
  pointerDown,
  pendingTextSelection,
  selectedLines,
  format,
  setFormat,
  execute,
}: FormatContext) {
  const updateFormat = useRef<() => void>(() => {});
  const lines = useRef(selectedLines);
  lines.current = selectedLines;
  /** Whether the toolbar stands over lines, which a change of them asks again. */
  const overLines = useRef(false);
  const current = useRef(format);
  current.current = format;

  /* ── Format toolbar ─────────────────────────────────────────────────── */

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    if (readOnly) return;
    let frame = 0;
    /* A mention's words are drawn, not written, so the browser's selection
       colour cannot reach them: a mention inside a selection is tinted here. */
    const tintMentions = () => {
      const root = blocksRef.current;
      if (!root) return;
      const selection = window.getSelection();
      const range =
        selection?.rangeCount && !selection.getRangeAt(0).collapsed
          ? selection.getRangeAt(0)
          : null;
      for (const token of root.querySelectorAll<HTMLElement>(".mention")) {
        const inside = Boolean(range?.intersectsNode(token));
        if (token.classList.contains("is-selected") !== inside)
          token.classList.toggle("is-selected", inside);
      }
    };
    const onSelectionChange = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        updateFormat.current();
        tintMentions();
      });
    };
    updateFormat.current = () => {
      if (pointerDown.current) {
        setFormat(null);
        return;
      }
      // Typing in the toolbar's own fields — the link being pasted in — takes
      // the selection out of the page. The toolbar stays on the words it was
      // opened for, or the link box would vanish with it at the first press.
      if (document.activeElement?.closest('[data-pop-group="format"]')) return;
      // An AI slash command's toolbar stays over its line while the caret
      // rests there: the caret landing after the trigger goes is not a new
      // selection.
      const ai = current.current?.ai;
      if (
        ai &&
        document.activeElement?.closest("[data-block-id]")?.getAttribute("data-block-id") ===
          ai.blockId
      )
        return;
      {
        const root = blocksRef.current;
        const textRanges = root ? selectedBlockRanges(root) : [];
        /* With no words selected, two lines or more selected as lines have
           the toolbar too, as Notion's words do: each line's words whole,
           standing over the first of them. */
        const selected =
          !textRanges.length && root && lines.current.length > 1 ? new Set(lines.current) : null;
        const first = selected
          ? rowsWithin(root).find((row) => selected.has(row.dataset.blockId ?? ""))
          : null;
        const ranges =
          selected && root
            ? lines.current
                .filter((id) => editableWithin(root, id))
                .map((id) => ({
                  blockId: id,
                  start: 0,
                  end: inlinePlainText(tree.by_id[id]?.content ?? []).length,
                }))
            : textRanges;
        const rect = selected
          ? (first?.querySelector(":scope > .block__content")?.getBoundingClientRect() ?? null)
          : selectionRect();
        const blocks = ranges.map((range) => tree.by_id[range.blockId]).filter(Boolean);
        const block = blocks[0];
        overLines.current = Boolean(selected);
        if (!rect || !block || blocks.some((item) => item?.kind === "code")) {
          setFormat(null);
          return;
        }
        // An empty line has no words to hold a mark: the others say what the lines are.
        const worded = ranges.filter((range) => range.end > range.start);
        const marked = worded.length ? worded : ranges;
        const sharedLink = rangeLink(block.content, ranges[0]!.start, ranges[0]!.end);
        setFormat({
          anchor: {
            top: rect.top,
            left: rect.left,
            bottom: rect.bottom,
            right: rect.right,
            width: rect.width,
            height: rect.height,
          },
          blockId: block.id,
          kind: block.kind,
          ranges,
          marks: Object.fromEntries(
            MARKS.map(({ mark }) => [
              mark,
              marked.every((range) =>
                rangeHasMark(
                  tree.by_id[range.blockId]?.content ?? [],
                  range.start,
                  range.end,
                  mark,
                ),
              ),
            ]),
          ) as Record<ToggleableMark, boolean>,
          link: marked.every(
            (range) =>
              rangeLink(tree.by_id[range.blockId]?.content ?? [], range.start, range.end) ===
              sharedLink,
          )
            ? sharedLink
            : undefined,
          color: (() => {
            const shared = rangeColor(block.content, ranges[0]!.start, ranges[0]!.end);
            return marked.every(
              (range) =>
                rangeColor(tree.by_id[range.blockId]?.content ?? [], range.start, range.end) ===
                shared,
            )
              ? shared
              : undefined;
          })(),
          text:
            ranges.length === 1
              ? inlinePlainText(block.content).slice(ranges[0]!.start, ranges[0]!.end)
              : undefined,
          lines: selected ? true : undefined,
        });
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [blocksRef, pointerDown, readOnly, setFormat, tree]);

  /* Lines selected or let go, or changed under the toolbar, ask it again:
     no selection of words moves when they are. */
  const linesKey = selectedLines.join(" ");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    if (readOnly || (lines.current.length < 2 && !overLines.current)) return;
    updateFormat.current();
  }, [linesKey, readOnly, tree]);

  /** Marks `ranges`; their words stay selected, unless `keep` is false
   *  (lines selected as lines, which stay so). */
  const applyMarkToBlocks = useCallback(
    (
      ranges: BlockTextRange[],
      mark: ToggleableMark | "link" | "color",
      value: boolean | string | undefined,
      keep = true,
    ) => {
      const mutations: BlockMutation[] = [];
      const forceIds: string[] = [];
      for (const range of ranges) {
        const block = tree.by_id[range.blockId];
        if (!block || block.kind === "code") continue;
        const transaction = updateBlockContent(
          tree,
          block.id,
          applyMarkToRange(block.content, range.start, range.end, mark, value),
        );
        if (transaction) mutations.push(...transaction.mutations);
        forceIds.push(block.id);
      }
      if (!mutations.length) return;
      if (keep) pendingTextSelection.current = { ranges, forceIds };
      execute({ mutations });
    },
    [execute, pendingTextSelection, tree],
  );

  const applyMark = useCallback(
    (mark: ToggleableMark | "link" | "color", value: boolean | string | undefined) => {
      if (format) applyMarkToBlocks(format.ranges, mark, value, !format.lines);
    },
    [applyMarkToBlocks, format],
  );

  /** ⌘K: the toolbar for the words selected, its Link box open. */
  const openLink = useCallback(() => {
    updateFormat.current();
    setFormat((current) => current && { ...current, linkRequested: true });
  }, [setFormat]);

  return { updateFormat, applyMark, applyMarkToBlocks, openLink };
}
