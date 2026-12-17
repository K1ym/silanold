/* oxlint-disable react/no-array-index-key -- Native range rectangles are rendered in DOM order. */
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { colorOf } from "../../components/Avatar.tsx";
import { personName } from "../../components/ProfileAvatar.tsx";
import { useActivity, useWorkspace } from "../../app/workspace-context.tsx";
import { pointRect, rangeRects } from "./selection.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";

interface Drawn {
  userId: string;
  /** Null for someone not on any roster here. */
  name: string | null;
  caret: { left: number; top: number; height: number };
  /** What they select, in the blocks' own coordinates. */
  highlights: { left: number; top: number; width: number; height: number }[];
}

export function RemoteCarets({ root }: { root: HTMLDivElement | null }) {
  const t = useNotesT();
  const { platform, rosters } = useWorkspace();
  const { presence } = useActivity();
  const [drawn, setDrawn] = useState<Drawn[]>([]);
  const layer = useRef<HTMLDivElement | null>(null);
  const me = platform?.bootstrap.user.id;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useLayoutEffect(() => {
    const blocks = root;
    if (!blocks) return;
    const nameOf = (userId: string) => {
      const member = Object.values(rosters)
        .flatMap((space) => space.members)
        .find((one) => one.id === userId);
      return member ? personName(member) : null;
    };
    const draw = () => {
      const origin = blocks.getBoundingClientRect();
      const at = (rect: DOMRect) => ({
        left: rect.left - origin.left,
        top: rect.top - origin.top,
        width: rect.width,
        height: rect.height,
      });
      const next: Drawn[] = [];
      for (const item of presence) {
        const selection = item.state?.selection;
        if (!item.online || item.userId === me || !selection) continue;
        const caret = pointRect(blocks, selection.focus);
        if (!caret) continue;
        next.push({
          userId: item.userId,
          name: nameOf(item.userId),
          caret: {
            left: caret.left - origin.left,
            top: caret.top - origin.top,
            height: caret.height || 18,
          },
          highlights: rangeRects(blocks, selection.anchor, selection.focus)
            .filter((rect) => rect.width > 0)
            .map(at),
        });
      }
      setDrawn((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
    };
    draw();
    // Typing here or there moves the text under a caret: drawn again once a
    // frame, for what changed in the blocks and not in this layer.
    let frame = 0;
    const soon = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          draw();
        });
    };
    const changes = new MutationObserver((records) => {
      if (records.some((record) => !layer.current?.contains(record.target))) soon();
    });
    changes.observe(blocks, { subtree: true, childList: true, characterData: true });
    const sizes = new ResizeObserver(soon);
    sizes.observe(blocks);
    return () => {
      changes.disconnect();
      sizes.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [root, presence, rosters, me]);

  if (!drawn.length) return null;
  return (
    <div ref={layer} className="remote-carets" aria-hidden="true">
      {drawn.map((one) => {
        // The colour follows the English fallback, the same in every language.
        const style = { "--caret-color": colorOf(one.name ?? "Someone") } as CSSProperties;
        return (
          <div key={one.userId} style={style} data-caret-for={one.userId}>
            {one.highlights.map((rect, index) => (
              <div key={index} className="remote-selection" style={rect} />
            ))}
            <div className="remote-caret" style={one.caret}>
              <span className="remote-caret__name">{one.name ?? t("Someone")}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
