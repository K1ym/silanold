/* oxlint-disable react/exhaustive-effect-dependencies, react/refs -- The contenteditable owns its native selection and redraws when the code highlighter becomes available. */
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  inlineFromText,
  inlinePlainText,
  inlineSignature,
  sameInlineContent,
  type DescribeMention,
} from "../../core/inline-content.ts";
import type { Block, InlineContent } from "../../core/types.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { editableHtml } from "./block-html.ts";
import { blockDefinition } from "./block-registry.tsx";
import { highlighterReady, whenHighlighterReady } from "./code-highlight.ts";
import { inlineFromNodes, keptOffset } from "./rich-text.ts";
import { focusRange, selectionOffsets } from "./selection.ts";

export const InlineEditor = memo(function InlineEditor({
  block,
  readOnly,
  describe,
  onChange,
  onKeyDown,
  onBeforeInput,
  onPaste,
}: {
  block: Block;
  readOnly: boolean;
  /** How a mention reads now. Stable for the editor's life; a title that
   *  changes later is redrawn by the editor, attribute by attribute. */
  describe?: DescribeMention | undefined;
  /** `composing` while an input method has the text: the DOM is not drawn
   *  again until it lets go. */
  onChange(content: InlineContent, text: string, element: HTMLElement, composing: boolean): void;
  onKeyDown(event: KeyboardEvent<HTMLElement>): void;
  /** The native `beforeinput`: React's own carries no `inputType`. */
  onBeforeInput(event: InputEvent): void;
  onPaste(event: ClipboardEvent<HTMLElement>): void;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  /** The HTML last written into a focused code block, to tell a redraw that
   *  is needed from one that is not. */
  const drawn = useRef("");
  const sync = useRef<(marks?: boolean) => void>(() => {});
  const t = useNotesT();
  const definition = blockDefinition(block.kind);
  const Tag = definition.tag ?? "div";
  const code = block.kind === "code";
  const [coloured, setColoured] = useState(highlighterReady);

  const beforeInput = useRef(onBeforeInput);
  beforeInput.current = onBeforeInput;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to native editor events for the lifetime of the view.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const listen = (event: InputEvent) => beforeInput.current(event);
    element.addEventListener("beforeinput", listen);
    return () => element.removeEventListener("beforeinput", listen);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Update the view when its asynchronous resource settles.
  useEffect(() => {
    if (!code || coloured) return;
    return whenHighlighterReady(() => setColoured(true));
  }, [code, coloured]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useLayoutEffect(() => {
    /* `marks`: the marks must agree as well as the words and mentions. */
    sync.current = (marks = false) => {
      const element = ref.current;
      if (!element) return;
      const html = editableHtml(block, describe);
      if (document.activeElement !== element) {
        if (element.innerHTML !== html) element.innerHTML = html;
        drawn.current = html;
        return;
      }
      if (composing.current) return;
      const showing = code ? null : inlineFromNodes(element);
      const shown = showing ? inlinePlainText(showing) : (element.textContent ?? "");
      const wanted = inlinePlainText(block.content);
      // Words and mentions both: a mention swapped for another is a change
      // even though the text around it is the same.
      const agree = showing
        ? marks
          ? sameInlineContent(showing, block.content)
          : inlineSignature(showing) === inlineSignature(block.content)
        : html === drawn.current && shown === wanted;
      if (agree) return;
      const selection = selectionOffsets(element);
      element.innerHTML = html;
      drawn.current = html;
      if (selection)
        focusRange(
          element,
          keptOffset(shown, wanted, selection.start),
          keptOffset(shown, wanted, selection.end),
        );
    };
    sync.current();
  }, [block, code, coloured, describe]);

  return (
    <Tag
      ref={(node: HTMLElement | null) => {
        ref.current = node;
      }}
      className="block__editable"
      contentEditable={!readOnly && definition.editable}
      suppressContentEditableWarning
      dir="ltr"
      role="textbox"
      aria-multiline="true"
      aria-label={t(definition.label)}
      data-placeholder={
        definition.placeholder === undefined ? undefined : t(definition.placeholder)
      }
      spellCheck={false}
      onInput={(event: FormEvent<HTMLElement>) => {
        const element = event.currentTarget;
        const text = element.textContent ?? "";
        // Code is its characters and nothing else: whatever markup a browser
        // leaves behind while typing, the colours are drawn again from these.
        onChange(
          code ? inlineFromText(text) : inlineFromNodes(element),
          text,
          element,
          composing.current,
        );
      }}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        if (code) {
          sync.current();
          return;
        }
        // Safari writes the committed text only after this event, so the
        // block is compared once the event is over.
        window.setTimeout(() => sync.current(true));
      }}
    />
  );
});
