import { useGT } from "gt-react";
import { useEffect, useState, type RefObject } from "react";

import { cn } from "../../lib/utils";
import type { SilanNoteTocEntry } from "./silanNotes.logic";

export function SilanNoteToc({
  entries,
  viewportRef,
}: {
  readonly entries: readonly SilanNoteTocEntry[];
  readonly viewportRef: RefObject<HTMLDivElement | null>;
}) {
  const gt = useGT();
  const [activeId, setActiveId] = useState<string>(entries[0]?.id ?? "__title__");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track active heading while scrolling the note viewport.
  useEffect(() => {
    const scroller = viewportRef.current;
    if (!scroller || entries.length === 0) return;

    let frame = 0;
    const measure = () => {
      frame = 0;
      const scrollerTop = scroller.getBoundingClientRect().top + 96;
      let current = entries[0]?.id ?? "__title__";
      for (const entry of entries) {
        if (entry.id === "__title__") continue;
        const el = scroller.querySelector<HTMLElement>(
          `.block[data-block-id="${CSS.escape(entry.id)}"]`,
        );
        if (el && el.getBoundingClientRect().top <= scrollerTop) {
          current = entry.id;
        }
      }
      setActiveId(current);
    };

    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };

    measure();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [entries, viewportRef]);

  return (
    <aside
      aria-label={gt("On this page", { $context: "silan notes toc" })}
      data-testid="silan-note-toc"
      className="sticky top-11 hidden w-42 shrink-0 flex-col gap-1.5 bg-background pt-11 pr-4 text-xs text-muted-foreground xl:flex"
    >
      <div className="mb-0.5 text-xs text-muted-foreground/80">
        {gt("On this page", { $context: "silan notes toc" })}
      </div>
      {entries.map((entry) => {
        const isCurrent = entry.id === activeId;
        return (
          <button
            key={entry.id}
            type="button"
            aria-current={isCurrent ? "location" : undefined}
            style={{
              paddingInlineStart: `${10 + Math.max(0, entry.level - 1) * 8}px`,
            }}
            onClick={() => {
              const scroller = viewportRef.current;
              if (!scroller) return;
              const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              if (entry.id === "__title__") {
                scroller.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
              } else {
                const target = scroller.querySelector<HTMLElement>(
                  `.block[data-block-id="${CSS.escape(entry.id)}"]`,
                );
                target?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
              }
              setActiveId(entry.id);
            }}
            className={cn(
              "cursor-pointer truncate border-s py-0.5 text-start transition-colors outline-hidden",
              isCurrent
                ? "border-foreground font-medium text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {entry.text}
          </button>
        );
      })}
    </aside>
  );
}
