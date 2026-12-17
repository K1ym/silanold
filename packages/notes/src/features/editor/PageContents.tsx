/* oxlint-disable react/exhaustive-effect-dependencies -- The heading count and IDs invalidate native scroll measurements. */
import { useEffect, useRef, useState, type RefObject } from "react";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

export interface ContentsEntry {
  id: string;
  level: 1 | 2 | 3;
  text: string;
}

/** Fewer headings than this make no contents: one heading is no outline. */
const FEWEST = 2;

/** How far under where a chosen heading lands its section still counts as
 *  the one being read, in CSS pixels. */
const READING_DEPTH = 72;

export function PageContents({
  entries,
  blocksRef,
}: {
  entries: readonly ContentsEntry[];
  /** The page's lines, whose headings are scrolled to. */
  blocksRef: RefObject<HTMLElement | null>;
}) {
  const t = useNotesT();
  const navRef = useRef<HTMLElement | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  /** The heading last chosen here: the one being read while it is on
   *  screen — one near the end may never scroll up to the top — until the
   *  reader scrolls the page themselves. */
  const chosen = useRef<string | null>(null);
  const key = entries.map((entry) => entry.id).join(" ");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    if (entries.length < FEWEST) return undefined;
    const nav = navRef.current;
    const scroller =
      nav?.closest<HTMLElement>("[data-notes-editor-viewport], .scroller") ??
      (document.scrollingElement as HTMLElement | null);
    if (!scroller) return undefined;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const view = scroller.getBoundingClientRect();
      const line =
        view.top + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0) + READING_DEPTH;
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      let reading: string | null = entries[0]?.id ?? null;
      for (const entry of entries) {
        const row = rowOf(blocksRef.current, entry.id);
        if (row && row.getBoundingClientRect().top <= line) reading = entry.id;
      }
      if (atEnd) reading = entries.at(-1)?.id ?? reading;
      const picked = chosen.current
        ? rowOf(blocksRef.current, chosen.current)?.getBoundingClientRect()
        : undefined;
      if (picked && picked.bottom > view.top && picked.top < view.bottom) reading = chosen.current;
      setCurrent(reading);
    };
    const scrolledByHand = () => {
      chosen.current = null;
    };
    const schedule = () => {
      frame ||= window.requestAnimationFrame(measure);
    };
    measure();
    scroller.addEventListener("scroll", schedule, { passive: true });
    scroller.addEventListener("wheel", scrolledByHand, { passive: true });
    scroller.addEventListener("touchstart", scrolledByHand, { passive: true });
    scroller.addEventListener("keydown", scrolledByHand);
    const resized = new ResizeObserver(schedule);
    resized.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", schedule);
      scroller.removeEventListener("wheel", scrolledByHand);
      scroller.removeEventListener("touchstart", scrolledByHand);
      scroller.removeEventListener("keydown", scrolledByHand);
      resized.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
    // `key` names the headings measured.
  }, [blocksRef, key]);

  if (entries.length < FEWEST) return null;

  const go = (id: string) => {
    const row = rowOf(blocksRef.current, id);
    if (!row) return;
    chosen.current = id;
    setCurrent(id);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  };

  return (
    <nav ref={navRef} className="contents" aria-label={t("Contents")}>
      <div className="contents__rail" aria-hidden="true">
        {entries.map((entry) => (
          <span
            key={entry.id}
            className={`contents__dash contents__dash--${entry.level} ${entry.id === current ? "is-current" : ""}`}
          />
        ))}
      </div>
      <ol className="contents__card">
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              className={`contents__entry contents__entry--${entry.level} ${entry.id === current ? "is-current" : ""}`}
              aria-current={entry.id === current ? "location" : undefined}
              onClick={() => go(entry.id)}
            >
              {entry.text}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function rowOf(container: HTMLElement | null, id: string): HTMLElement | null {
  return container?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`) ?? null;
}
