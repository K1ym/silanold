/* oxlint-disable react/exhaustive-effect-dependencies -- The contenteditable preserves its native event listeners across value edits. */
import { Link2 } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Popover } from "../../components/Popover.tsx";
import { linkifyContent } from "../../core/autolink.ts";
import {
  applyMarkToRange,
  inlinePlainText,
  inlineToHtml,
  isWebAddress,
  isWebLink,
  rangeHasMark,
  rangeLink,
  replaceRange,
  sameInlineContent,
  type ToggleableMark,
} from "../../core/inline-content.ts";
import { imeComposing } from "../../core/keyboard.ts";
import { normalizeCell } from "../../core/simple-table.ts";
import { replaceInTitle, titleRuns } from "../../core/title.ts";
import type { InlineContent } from "../../core/types.ts";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import type { DismissReason } from "../../hooks/useDismiss.ts";
import { useRovingFocus } from "../../hooks/useRovingFocus.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { LinkForm, linkHref, selectedAddress } from "./FormatToolbar.tsx";
import { inlineFromNodes, keptOffset } from "./rich-text.ts";
import { focusRange, selectionOffsets, selectionRect } from "./selection.ts";
import { markForKey, MARKS } from "./marks.ts";

export interface FieldGrammar {
  /** Words made fit for the field. */
  normalize(content: InlineContent): InlineContent;
  /** The field's markup for its words. */
  html(content: InlineContent): string;
  /** Elements that may stand in the field; a browser's stray others (a rich
   *  drop, an emptied field's <br>) are drawn away at once. */
  tags: ReadonlySet<string>;
  /** Shift+Enter makes a new line in the field. */
  lines: boolean;
  /** ⌘B, ⌘I, ⌘U, ⌘⇧S and ⌘E mark words, and the bar offers them. */
  marks: boolean;
}

/** A page's name: words and links, one line (core/title.ts). */
export const NAME_GRAMMAR: FieldGrammar = {
  normalize: titleRuns,
  html: (content) => inlineToHtml(content),
  tags: new Set(["A"]),
  lines: false,
  marks: false,
};

/** A simple table's cell: words, marks and links, over lines of its own. As
 *  a paragraph's editable, a final line break gets a `<br>` after it, which
 *  no offset sees and reading drops, so the empty line it starts shows. */
export const CELL_GRAMMAR: FieldGrammar = {
  normalize: normalizeCell,
  html: (content) => {
    const html = inlineToHtml(content, undefined, true);
    return inlinePlainText(content).endsWith("\n") ? `${html}<br>` : html;
  },
  tags: new Set(["A", "STRONG", "B", "EM", "I", "U", "S", "CODE", "BR", "SPAN"]),
  lines: true,
  marks: true,
};

const POP_GROUP = "field-bar";
/** The words the field shows now, read back. */
function shownWords(element: HTMLElement, grammar: FieldGrammar): InlineContent {
  return grammar.normalize(inlineFromNodes(element));
}

/** Whether the field holds only markup its grammar draws. */
function holdsOnly(element: HTMLElement, grammar: FieldGrammar): boolean {
  for (const child of element.querySelectorAll("*")) {
    if (!grammar.tags.has(child.tagName)) return false;
  }
  return true;
}

/** Words selected in the field: where, and what they are now. */
interface FieldSelection {
  anchor: AnchorRect;
  start: number;
  end: number;
  link?: string | undefined;
  marks: Record<ToggleableMark, boolean>;
  words: string;
}

/** Opens a link from a field: a web address in a new tab, a page of this
 *  workspace (`#page`) by the place's own `onOpenPage`. */
export function followHref(
  href: string,
  full: boolean,
  onOpenPage?: (href: string, full: boolean) => void,
): void {
  if (isWebLink(href)) window.open(href, "_blank", "noopener,noreferrer");
  else if (href.startsWith("#")) onOpenPage?.(href, full);
}

export interface RichFieldProps {
  grammar: FieldGrammar;
  content: InlineContent;
  className: string;
  label: string;
  placeholder: string;
  readOnly?: boolean | undefined;
  /** `data-history-field`: undo brings the caret back here. */
  historyField?: string | undefined;
  /** Takes the caret when it appears: all of it selected, after it, or at
   *  an offset among its words. */
  focusOnMount?: "all" | "end" | number | undefined;
  elementRef?: ((element: HTMLElement | null) => void) | undefined;
  onChange(next: InlineContent): void;
  /** The place's own keys — Enter, Escape, Tab, the arrows. A key it
   *  prevents is spent. */
  onKeyDown?: ((event: KeyboardEvent<HTMLElement>) => void) | undefined;
  /** A paste the place takes itself (a grid into a table); true when it did. */
  onPasteFirst?: ((event: ClipboardEvent<HTMLElement>) => boolean) | undefined;
  onFocus?: (() => void) | undefined;
  /** The field let go of — never for its own bar or Link box taking the focus. */
  onBlur?: (() => void) | undefined;
  /** A link to a page of this workspace, clicked. */
  onOpenPage?: ((href: string, full: boolean) => void) | undefined;
}

export function RichField({
  grammar,
  content,
  className,
  label,
  placeholder,
  readOnly = false,
  historyField,
  focusOnMount,
  elementRef,
  onChange,
  onKeyDown,
  onPasteFirst,
  onFocus,
  onBlur,
  onOpenPage,
}: RichFieldProps) {
  const t = useNotesT();
  const ref = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  const sync = useRef<() => void>(() => {});
  const [bar, setBar] = useState<FieldSelection | null>(null);
  const barKeys = useRovingFocus<HTMLDivElement>();
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState("");

  /* Drawn from the words — at once while the field does not hold the caret;
     holding it, only when they changed from elsewhere, the caret kept among
     the words around it. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useLayoutEffect(() => {
    sync.current = () => {
      const element = ref.current;
      if (!element) return;
      const html = grammar.html(content);
      if (document.activeElement !== element) {
        if (element.innerHTML !== html) element.innerHTML = html;
      } else if (!composing.current) {
        const showing = shownWords(element, grammar);
        if (!sameInlineContent(showing, content) || !holdsOnly(element, grammar)) {
          const selection = selectionOffsets(element);
          const shown = inlinePlainText(showing);
          const wanted = inlinePlainText(content);
          element.innerHTML = html;
          if (selection)
            focusRange(
              element,
              keptOffset(shown, wanted, selection.start),
              keptOffset(shown, wanted, selection.end),
            );
        }
      }
      element.toggleAttribute("data-blank", !element.textContent);
    };
    sync.current();
  }, [content, grammar]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore browser focus after applying the editor transaction.
  useLayoutEffect(() => {
    const element = ref.current;
    if (focusOnMount === undefined || !element || readOnly) return;
    const length = element.textContent?.length ?? 0;
    const at =
      focusOnMount === "all" ? 0 : focusOnMount === "end" ? length : Math.min(focusOnMount, length);
    focusRange(element, at, focusOnMount === "all" ? length : at);
    // Only as it appears.
  }, []);

  /* What the field does not hold is refused before it is made: a paragraph
     break always, a line break where there are no lines (the field makes its
     own), and the browser's own bold and italic. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to native editor events for the lifetime of the view.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const refuse = (event: InputEvent) => {
      if (
        event.inputType === "insertParagraph" ||
        event.inputType === "insertLineBreak" ||
        event.inputType.startsWith("format")
      ) {
        event.preventDefault();
      }
    };
    element.addEventListener("beforeinput", refuse);
    return () => element.removeEventListener("beforeinput", refuse);
  }, []);

  /** Draws `next` at once, the caret or selection placed, and writes it. */
  const draw = (next: InlineContent, start: number, end = start) => {
    const element = ref.current;
    if (!element) return;
    element.innerHTML = grammar.html(next);
    element.toggleAttribute("data-blank", !element.textContent);
    focusRange(element, start, end);
    onChange(next);
  };

  /** The words selected in the field now, when there are some. */
  const measure = (): FieldSelection | null => {
    const element = ref.current;
    if (!element || document.activeElement !== element) return null;
    const offsets = selectionOffsets(element);
    const rect = selectionRect();
    if (!offsets || !rect || offsets.start === offsets.end) return null;
    const start = Math.min(offsets.start, offsets.end);
    const end = Math.max(offsets.start, offsets.end);
    const words = shownWords(element, grammar);
    return {
      anchor: {
        top: rect.top,
        left: rect.left,
        bottom: rect.bottom,
        right: rect.right,
        width: rect.width,
        height: rect.height,
      },
      start,
      end,
      link: rangeLink(words, start, end),
      marks: Object.fromEntries(
        MARKS.map(({ mark }) => [mark, rangeHasMark(words, start, end, mark)]),
      ) as Record<ToggleableMark, boolean>,
      words: inlinePlainText(words).slice(start, end),
    };
  };

  const offerBar = () => {
    if (readOnly) return;
    requestAnimationFrame(() => {
      if (!composing.current) setBar(measure());
    });
  };

  /* The bar follows the selection while it lasts, and goes with it. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    if (!bar) return;
    const onSelectionChange = () => {
      // Typing the link takes the caret into the box.
      if (document.activeElement?.closest(`[data-pop-group="${POP_GROUP}"]`)) return;
      const next = measure();
      if (!next) {
        setBar(null);
        setLinkOpen(false);
      } else if (next.start !== bar.start || next.end !== bar.end) {
        setBar(next);
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
    // `measure` reads the DOM, not state.
  }, [bar]);

  const openBox = (at: FieldSelection) => {
    setBar(at);
    setHref(at.link ?? selectedAddress(at.words) ?? "");
    setLinkOpen(true);
  };

  const setLink = (value: string | undefined) => {
    const element = ref.current;
    const at = bar;
    setLinkOpen(false);
    setBar(null);
    if (!element || !at) return;
    draw(
      grammar.normalize(
        applyMarkToRange(shownWords(element, grammar), at.start, at.end, "link", value),
      ),
      at.start,
      at.end,
    );
  };

  /** A mark on the words selected, or off them when they all carry it. */
  const toggleMark = (mark: ToggleableMark, range?: { start: number; end: number }) => {
    const element = ref.current;
    if (!element || readOnly) return;
    const offsets = range ?? selectionOffsets(element);
    if (!offsets || offsets.start === offsets.end) return;
    const start = Math.min(offsets.start, offsets.end);
    const end = Math.max(offsets.start, offsets.end);
    const words = shownWords(element, grammar);
    const on = !rangeHasMark(words, start, end, mark);
    draw(grammar.normalize(applyMarkToRange(words, start, end, mark, on || undefined)), start, end);
    const next = measure();
    if (bar && next) setBar(next);
  };

  const closeBox = (reason: DismissReason) => {
    setLinkOpen(false);
    const element = ref.current;
    const at = bar;
    if (reason === "escape" && element && at) {
      // Back to the words, still selected and their bar with them, as the
      // text toolbar's box does.
      focusRange(element, at.start, at.end);
      return;
    }
    setBar(null);
    // Pressed away from the box: the field was let go of while the box held
    // the caret, so the place hears it now.
    requestAnimationFrame(() => {
      if (document.activeElement !== ref.current) onBlur?.();
    });
  };

  const onInput = () => {
    const element = ref.current;
    if (!element || readOnly) return;
    const next = shownWords(element, grammar);
    if (!composing.current && !holdsOnly(element, grammar)) {
      const selection = selectionOffsets(element);
      element.innerHTML = grammar.html(next);
      if (selection) focusRange(element, selection.start, selection.end);
    }
    element.toggleAttribute("data-blank", !element.textContent);
    onChange(next);
  };

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (imeComposing(event)) return;
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    // A new line of the field's own comes before the place's Enter.
    if (event.key === "Enter" && event.shiftKey && grammar.lines && !meta) {
      event.preventDefault();
      const element = ref.current;
      if (!element || readOnly) return;
      const words = shownWords(element, grammar);
      const length = inlinePlainText(words).length;
      const offsets = selectionOffsets(element) ?? { start: length, end: length };
      const start = Math.min(offsets.start, offsets.end);
      const end = Math.max(offsets.start, offsets.end);
      draw(grammar.normalize(replaceRange(words, start, end, "\n")), start + 1);
      return;
    }
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "Enter") {
      event.preventDefault();
      return;
    }
    if (meta && !event.altKey) {
      const mark = markForKey(event);
      if (mark && (grammar.marks || mark === "bold" || mark === "italic" || mark === "underline")) {
        // A name holds no marks: the browser's own are refused too.
        event.preventDefault();
        if (grammar.marks) toggleMark(mark);
        return;
      }
      if (key === "k" && !event.shiftKey && !readOnly) {
        // Words selected: their Link box. Nothing selected: left to Quick Find.
        const at = measure();
        if (!at) return;
        event.preventDefault();
        openBox(at);
      }
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLElement>) => {
    if (onPasteFirst?.(event)) return;
    event.preventDefault();
    const element = ref.current;
    if (!element || readOnly) return;
    const text = event.clipboardData.getData("text/plain");
    // A picture, or nothing: the field takes words only.
    if (!text) return;
    const words = shownWords(element, grammar);
    const length = inlinePlainText(words).length;
    const offsets = selectionOffsets(element) ?? { start: length, end: length };
    const start = Math.min(offsets.start, offsets.end);
    const end = Math.max(offsets.start, offsets.end);
    const address = text.trim();
    setBar(null);
    setLinkOpen(false);
    // A web address pasted over selected words links THOSE words.
    if (start !== end && isWebAddress(address)) {
      draw(grammar.normalize(applyMarkToRange(words, start, end, "link", address)), start, end);
      return;
    }
    // Anything else is words — one line in a name — an address among them
    // linked.
    const line = grammar.lines
      ? text.replace(/\r\n?/g, "\n").replace(/\n$/, "")
      : text.replace(/\r?\n$/, "").replace(/\s*[\r\n]+\s*/g, " ");
    const inserted = grammar.lines
      ? replaceRange(words, start, end, line)
      : replaceInTitle(words, start, end, line);
    draw(
      grammar.normalize(linkifyContent(inserted, start, start + line.length)),
      start + line.length,
    );
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    // A file dropped on the field is not its; words dropped are typed in.
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  };

  const onClick = (event: ReactMouseEvent<HTMLElement>) => {
    const anchor = (event.target as Element | null)?.closest?.("a[href]");
    if (!anchor || !event.currentTarget.contains(anchor)) return;
    event.preventDefault();
    // A click that ends a selection was selecting words, not pressing the link.
    if (window.getSelection()?.isCollapsed === false) return;
    followHref(anchor.getAttribute("href") ?? "", event.metaKey || event.ctrlKey, onOpenPage);
  };

  const onFieldBlur = (event: FocusEvent<HTMLElement>) => {
    // The field's own bar or Link box taking the caret is not a letting go.
    if ((event.relatedTarget as Element | null)?.closest?.(`[data-pop-group="${POP_GROUP}"]`))
      return;
    setBar(null);
    setLinkOpen(false);
    sync.current();
    onBlur?.();
  };

  return (
    <>
      <span
        ref={(element: HTMLElement | null) => {
          ref.current = element;
          elementRef?.(element);
        }}
        className={`title-field ${className}`}
        contentEditable={!readOnly}
        suppressContentEditableWarning
        spellCheck={false}
        role="textbox"
        aria-label={label}
        aria-multiline={grammar.lines}
        aria-placeholder={placeholder}
        aria-readonly={readOnly || undefined}
        data-placeholder={placeholder}
        data-history-field={historyField}
        onInput={onInput}
        onKeyDown={onKey}
        onKeyUp={(event) => {
          if (
            event.shiftKey ||
            event.key === "Shift" ||
            ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a")
          )
            offerBar();
        }}
        onMouseUp={offerBar}
        onPaste={onPaste}
        onDrop={onDrop}
        onDragStart={(event) => event.preventDefault()}
        onClick={onClick}
        onFocus={onFocus}
        onBlur={onFieldBlur}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          // Safari writes the committed words only after this event.
          window.setTimeout(() => sync.current());
        }}
      />
      {bar && !readOnly && !linkOpen ? (
        <Popover
          open
          anchor={bar.anchor}
          placement="top-start"
          gap={8}
          role="toolbar"
          label={grammar.marks ? t("Cell formatting") : t("Name")}
          group={POP_GROUP}
          keepFocus
          onDismiss={() => setBar(null)}
        >
          <div className="format-bar" {...barKeys}>
            {grammar.marks ? (
              <div className="format-bar__group">
                {MARKS.map(({ mark, label: markLabel, icon: Icon }) => (
                  <button
                    type="button"
                    key={mark}
                    className={`icon-btn ${bar.marks[mark] ? "is-on" : ""}`}
                    aria-label={t(markLabel)}
                    aria-pressed={bar.marks[mark]}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => toggleMark(mark, bar)}
                  >
                    <Icon size={15} />
                  </button>
                ))}
              </div>
            ) : null}
            <div className="format-bar__group">
              <button
                type="button"
                className={`format-bar__turn ${bar.link ? "is-on" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => openBox(bar)}
              >
                <Link2 size={15} />
                {bar.link ? t("Edit link") : t("Link")}
              </button>
            </div>
          </div>
        </Popover>
      ) : null}
      <Popover
        open={linkOpen && Boolean(bar)}
        anchor={bar?.anchor ?? null}
        gap={8}
        placement="bottom-start"
        role="dialog"
        label={t("Link")}
        group={POP_GROUP}
        closeOnScroll={false}
        onDismiss={closeBox}
      >
        <LinkForm
          value={href}
          linked={Boolean(bar?.link)}
          onValue={setHref}
          onSubmit={() => setLink(linkHref(href))}
          onRemove={() => setLink(undefined)}
        />
      </Popover>
    </>
  );
}
