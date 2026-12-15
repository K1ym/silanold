import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { formatShortSilanMonthDay } from "../../components/silan/SilanConversation.logic";
import { InlineButton } from "../../components/ui/button";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import type { SilanNoteBlockAuthorship } from "./silanNotesEditing.logic";
import "./silanNotes.css";

const AUTHORSHIP_CARD_WIDTH = 280;
const AUTHORSHIP_CARD_GAP = 6;
const AUTHORSHIP_VIEWPORT_MARGIN = 16;
const AUTHORSHIP_FALLBACK_HEIGHT = 112;
const AUTHORSHIP_HOVER_CLOSE_MS = 320;

function formatAuthorshipTimestamp(iso: string | undefined, gt: ReturnType<typeof useGT>): string {
  if (!iso) return gt("Recently", { $context: "silan note authorship time" });
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const hh = String(parsed.getHours()).padStart(2, "0");
  const mm = String(parsed.getMinutes()).padStart(2, "0");
  const now = new Date();
  const sameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();
  if (sameDay) {
    return gt("Today {time}", {
      time: `${hh}:${mm}`,
      $context: "silan note authorship today time",
    });
  }
  return `${formatShortSilanMonthDay(iso)} ${hh}:${mm}`;
}

export function SilanNoteAuthorshipLayer({
  viewportRef,
  authorshipByBlockId,
  activeReviewBlockId,
  sourceTopicTitle,
  onClearActiveReviewBlock,
  onKeepBlock,
  onRevertBlock,
  onOpenSourceTopic,
}: {
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly authorshipByBlockId: ReadonlyMap<string, SilanNoteBlockAuthorship>;
  readonly activeReviewBlockId: string | null;
  readonly sourceTopicTitle?: string | null;
  readonly onClearActiveReviewBlock?: () => void;
  readonly onKeepBlock: (blockId: string, revision: number) => void;
  readonly onRevertBlock: (blockId: string) => void;
  readonly onOpenSourceTopic?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [cardHeight, setCardHeight] = useState(AUTHORSHIP_FALLBACK_HEIGHT);
  const [cardAnchor, setCardAnchor] = useState<{
    readonly blockId: string;
    readonly top: number;
    readonly left: number;
    readonly placement: "above" | "below";
  } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerOverCardRef = useRef(false);
  const hoverPointerXRef = useRef<number | null>(null);
  const hoveredBlockIdRef = useRef<string | null>(null);

  const clearHideTimer = () => {
    if (hideTimerRef.current !== undefined) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = undefined;
    }
  };

  const scheduleHide = () => {
    if (pointerOverCardRef.current || hideTimerRef.current !== undefined) return;
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = undefined;
      hoveredBlockIdRef.current = null;
      setHoveredBlockId(null);
    }, AUTHORSHIP_HOVER_CLOSE_MS);
  };

  const dismissCard = () => {
    pointerOverCardRef.current = false;
    hoverPointerXRef.current = null;
    hoveredBlockIdRef.current = null;
    clearHideTimer();
    setHoveredBlockId(null);
    onClearActiveReviewBlock?.();
  };

  // Stamp `data-silan-author` and `data-silan-author-badge` onto rendered `.block[data-block-id]` nodes
  // without touching `BlockRow` memoization inside `@t3tools/notes`.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize authorship markers onto contenteditable DOM blocks.
  useLayoutEffect(() => {
    const root = viewportRef.current;
    if (!root) return;
    const nodes = root.querySelectorAll<HTMLElement>(".block[data-block-id]");
    for (const node of nodes) {
      const id = node.dataset.blockId;
      const info = id ? authorshipByBlockId.get(id) : undefined;
      const editable = node.querySelector<HTMLElement>(".block__editable");
      if (info?.kind === "silan" && info.unreviewed) {
        node.setAttribute("data-silan-author", "silan");
        node.removeAttribute("data-silan-author-badge");
        editable?.removeAttribute("data-silan-author-badge");
      } else if (info?.kind === "bot") {
        node.setAttribute("data-silan-author", "bot");
        const timeText = formatAuthorshipTimestamp(info.updatedAt, gt);
        const badgeText = info.botName
          ? gt("{bot} · {time}", {
              bot: info.botName,
              time: timeText,
              $context: "silan note bot authorship badge",
            })
          : timeText;
        node.setAttribute("data-silan-author-badge", badgeText);
        editable?.setAttribute("data-silan-author-badge", badgeText);
      } else {
        node.removeAttribute("data-silan-author");
        node.removeAttribute("data-silan-author-badge");
        editable?.removeAttribute("data-silan-author-badge");
      }
    }
  }, [authorshipByBlockId, gt, viewportRef]);

  const effectiveBlockId = hoveredBlockId ?? activeReviewBlockId;
  const activeInfo = effectiveBlockId ? authorshipByBlockId.get(effectiveBlockId) : undefined;
  const showPopover = Boolean(activeInfo && activeInfo.kind === "silan" && activeInfo.unreviewed);
  const cardRect =
    showPopover && effectiveBlockId && cardAnchor?.blockId === effectiveBlockId ? cardAnchor : null;

  // Track hovered `[data-silan-author="silan"]` blocks inside the note viewport.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Delegate hover events across dynamic block nodes.
  useEffect(() => {
    const root = viewportRef.current;
    if (!root) return;

    const handlePointerMove = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const silanBlock = target.closest<HTMLElement>('.block[data-silan-author="silan"]');
      if (silanBlock && root.contains(silanBlock)) {
        if (hideTimerRef.current !== undefined) {
          clearTimeout(hideTimerRef.current);
          hideTimerRef.current = undefined;
        }
        const blockId = silanBlock.dataset.blockId ?? null;
        if (blockId !== hoveredBlockIdRef.current) {
          hoveredBlockIdRef.current = blockId;
          hoverPointerXRef.current = event.clientX;
        }
        setHoveredBlockId(blockId);
      } else if (!pointerOverCardRef.current && hideTimerRef.current === undefined) {
        hideTimerRef.current = setTimeout(() => {
          hideTimerRef.current = undefined;
          hoveredBlockIdRef.current = null;
          setHoveredBlockId(null);
        }, AUTHORSHIP_HOVER_CLOSE_MS);
      }
    };

    const handlePointerLeave = () => {
      if (pointerOverCardRef.current || hideTimerRef.current !== undefined) return;
      hideTimerRef.current = setTimeout(() => {
        hideTimerRef.current = undefined;
        hoveredBlockIdRef.current = null;
        setHoveredBlockId(null);
      }, AUTHORSHIP_HOVER_CLOSE_MS);
    };

    root.addEventListener("pointermove", handlePointerMove);
    root.addEventListener("pointerleave", handlePointerLeave);
    return () => {
      if (hideTimerRef.current !== undefined) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = undefined;
      }
      root.removeEventListener("pointermove", handlePointerMove);
      root.removeEventListener("pointerleave", handlePointerLeave);
    };
  }, [viewportRef]);

  // Dismiss pinned review authorship card on outside pointerdown, Escape, or non-empty text selection.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss floating authorship card when user selects text or clicks elsewhere.
  useEffect(() => {
    if (!showPopover) return;
    const dismiss = () => {
      pointerOverCardRef.current = false;
      hoverPointerXRef.current = null;
      hoveredBlockIdRef.current = null;
      if (hideTimerRef.current !== undefined) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = undefined;
      }
      setHoveredBlockId(null);
      onClearActiveReviewBlock?.();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (
        target.closest('[data-testid="silan-note-authorship-card"]') ||
        target.closest('[data-testid="silan-notes-review-pill"]')
      ) {
        return;
      }
      dismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        dismiss();
      }
    };
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) {
        dismiss();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [onClearActiveReviewBlock, showPopover]);

  // Track real rendered card height so above-placement matches the card without overlapping or leaving a gap.
  const hasCardAnchor = cardRect !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure floating card height from DOM layout.
  useLayoutEffect(() => {
    if (!showPopover || !hasCardAnchor) return;
    const node = cardRef.current;
    if (!node) return;
    const measure = () => {
      const nextHeight = node.offsetHeight;
      if (nextHeight > 0) setCardHeight(nextHeight);
    };
    measure();
    return observeResize(node, measure);
  }, [hasCardAnchor, showPopover]);

  // Measure target block position for the floating authorship card.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reposition authorship popover on layout, scroll, and resize.
  useLayoutEffect(() => {
    if (!showPopover || !effectiveBlockId) return;
    const root = viewportRef.current;
    if (!root) return;

    let frame = 0;
    const updateRect = () => {
      frame = 0;
      const el = root.querySelector<HTMLElement>(
        `.block[data-block-id="${CSS.escape(effectiveBlockId)}"]`,
      );
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const maxBlockLeft = Math.max(rect.left, rect.right - AUTHORSHIP_CARD_WIDTH);
      const pointerAnchor =
        hoveredBlockId === effectiveBlockId && hoverPointerXRef.current !== null
          ? Math.min(maxBlockLeft, Math.max(rect.left, hoverPointerXRef.current - 32))
          : rect.left;
      const preferredLeft = Math.min(
        vw - AUTHORSHIP_CARD_WIDTH - AUTHORSHIP_VIEWPORT_MARGIN,
        Math.max(AUTHORSHIP_VIEWPORT_MARGIN, pointerAnchor),
      );
      const fitsBelow =
        rect.bottom + AUTHORSHIP_CARD_GAP + cardHeight + AUTHORSHIP_VIEWPORT_MARGIN <= vh;
      const fitsAbove = rect.top - AUTHORSHIP_CARD_GAP - cardHeight >= AUTHORSHIP_VIEWPORT_MARGIN;
      const placement: "above" | "below" = fitsBelow
        ? "below"
        : fitsAbove
          ? "above"
          : vh - rect.bottom >= rect.top
            ? "below"
            : "above";
      const preferredTop =
        placement === "below"
          ? Math.min(
              vh - cardHeight - AUTHORSHIP_CARD_GAP - AUTHORSHIP_VIEWPORT_MARGIN,
              Math.max(AUTHORSHIP_VIEWPORT_MARGIN, rect.bottom),
            )
          : Math.max(AUTHORSHIP_VIEWPORT_MARGIN, rect.top - cardHeight - AUTHORSHIP_CARD_GAP);
      setCardAnchor({
        blockId: effectiveBlockId,
        top: preferredTop,
        left: preferredLeft,
        placement,
      });
    };

    const scheduleRect = () => {
      if (!frame) frame = window.requestAnimationFrame(updateRect);
    };

    updateRect();
    root.addEventListener("scroll", scheduleRect, { passive: true });
    window.addEventListener("resize", scheduleRect);
    return () => {
      root.removeEventListener("scroll", scheduleRect);
      window.removeEventListener("resize", scheduleRect);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [cardHeight, effectiveBlockId, hoveredBlockId, showPopover, viewportRef]);

  if (!showPopover || !activeInfo || !cardRect || typeof document === "undefined") {
    return null;
  }

  const timeLabel = formatAuthorshipTimestamp(activeInfo.updatedAt, gt);

  return createPortal(
    <div
      style={{
        position: "fixed",
        top: `${cardRect.top}px`,
        left: `${cardRect.left}px`,
        width: `${AUTHORSHIP_CARD_WIDTH}px`,
        zIndex: 55,
        paddingTop: cardRect.placement === "below" ? `${AUTHORSHIP_CARD_GAP}px` : undefined,
        paddingBottom: cardRect.placement === "above" ? `${AUTHORSHIP_CARD_GAP}px` : undefined,
      }}
      onPointerEnter={() => {
        pointerOverCardRef.current = true;
        clearHideTimer();
      }}
      onPointerLeave={() => {
        pointerOverCardRef.current = false;
        scheduleHide();
      }}
    >
      <div
        ref={cardRef}
        role="region"
        aria-label={gt("Silan section authorship", { $context: "silan note authorship card" })}
        data-testid="silan-note-authorship-card"
        data-placement={cardRect.placement}
        onPointerEnter={() => {
          pointerOverCardRef.current = true;
          clearHideTimer();
        }}
        className={cn(
          "rounded-xl bg-popover px-3.5 py-2.5 text-xs leading-4.5 text-popover-foreground shadow-silan-overlay transition-[opacity,transform,scale,translate] duration-(--silan-dur-enter,150ms) ease-(--silan-ease-out) starting:opacity-0 starting:scale-[0.96] motion-reduce:transition-none",
          cardRect.placement === "above"
            ? "origin-bottom-left starting:translate-y-0.5"
            : "origin-top-left starting:-translate-y-0.5",
        )}
      >
        <div className="font-medium text-foreground">
          {gt("Written by Silan · {time}", {
            time: timeLabel,
            $context: "silan note authorship card header",
          })}
        </div>
        <div className="mt-1 text-muted-foreground">
          {sourceTopicTitle
            ? gt('From "{topic}". Editing this section clears the marker.', {
                topic: sourceTopicTitle,
                $context: "silan note authorship card body with topic",
              })
            : gt("Editing this section clears the marker.", {
                $context: "silan note authorship card body",
              })}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <InlineButton
            tone="default"
            onClick={() => {
              onKeepBlock(activeInfo.blockId, activeInfo.revision);
              dismissCard();
            }}
          >
            {gt("Keep", { $context: "silan note authorship keep" })}
          </InlineButton>
          <InlineButton
            tone="muted"
            onClick={() => {
              onRevertBlock(activeInfo.blockId);
              dismissCard();
            }}
          >
            {gt("Delete this section", { $context: "silan note authorship delete" })}
          </InlineButton>
          {onOpenSourceTopic ? (
            <InlineButton
              tone="muted"
              onClick={() => {
                dismissCard();
                onOpenSourceTopic();
              }}
            >
              {gt("Open topic", { $context: "silan note authorship open topic" })}
            </InlineButton>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
