import { describe, expect, it } from "vite-plus/test";
import {
  TIMELINE_ROW_GAP_PX,
  TIMELINE_VIRTUAL_OVERSCAN_PX,
  TIMELINE_VIRTUAL_PINNED_TAIL,
  TIMELINE_VIRTUAL_THRESHOLD,
  computeScrollAnchorAdjustment,
  computeTimelineVirtualWindow,
  estimateTimelineRowHeight,
  quantizeTimelineScrollTop,
  updateMeasuredRowHeight,
  type TimelineVirtualItem,
} from "./silanTimelineVirtual.logic";

function makeItems(count: number, estimatedHeight = 200): ReadonlyArray<TimelineVirtualItem> {
  return Array.from({ length: count }, (_, index) => ({
    id: `msg-${index}`,
    estimatedHeight,
  }));
}

function renderedTotalHeight(
  segments: ReturnType<typeof computeTimelineVirtualWindow>["segments"],
  offsets: ReturnType<typeof computeTimelineVirtualWindow>["offsets"],
  rowGapPx = TIMELINE_ROW_GAP_PX,
): number {
  let childrenCount = 0;
  let height = 0;
  for (const segment of segments) {
    if (segment.kind === "spacer") {
      childrenCount += 1;
      height += segment.heightPx;
    } else {
      for (let i = segment.start; i <= segment.end; i += 1) {
        childrenCount += 1;
        height += offsets[i]!.height;
      }
    }
  }
  return childrenCount === 0 ? 0 : height + (childrenCount - 1) * rowGapPx;
}

describe("silanTimelineVirtual.logic", () => {
  it("renders conversations at or below the 32-item threshold directly without virtualization", () => {
    const items = makeItems(TIMELINE_VIRTUAL_THRESHOLD, 180);
    const window = computeTimelineVirtualWindow({
      items,
      measuredHeights: new Map(),
      viewportScrollTop: 0,
      viewportHeight: 800,
    });

    expect(window.isVirtualized).toBe(false);
    expect(window.mountedCount).toBe(TIMELINE_VIRTUAL_THRESHOLD);
    expect(window.segments).toEqual([
      { kind: "items", start: 0, end: TIMELINE_VIRTUAL_THRESHOLD - 1 },
    ]);
    expect(renderedTotalHeight(window.segments, window.offsets)).toBe(window.totalHeightPx);
  });

  it("virtualizes a 150-turn conversation with overscan while pinning the streaming tail", () => {
    const items = makeItems(150, 200);
    const measuredHeights = new Map<string, number>();

    // Scrolled to the top of a 150-turn conversation.
    const topWindow = computeTimelineVirtualWindow({
      items,
      measuredHeights,
      viewportScrollTop: 0,
      viewportHeight: 800,
      overscanPx: TIMELINE_VIRTUAL_OVERSCAN_PX,
      pinnedTailCount: TIMELINE_VIRTUAL_PINNED_TAIL,
    });

    expect(topWindow.isVirtualized).toBe(true);
    expect(topWindow.mountedCount).toBeLessThan(25);
    expect(topWindow.segments[0]).toMatchObject({ kind: "items", start: 0 });
    expect(topWindow.segments.at(-1)).toEqual({ kind: "items", start: 146, end: 149 });
    expect(renderedTotalHeight(topWindow.segments, topWindow.offsets)).toBe(
      topWindow.totalHeightPx,
    );

    // Scrolled to the middle of the conversation: has top spacer, visible slice, middle spacer, and pinned tail.
    const midOffset = topWindow.offsets[75]!.top;
    const midWindow = computeTimelineVirtualWindow({
      items,
      measuredHeights,
      viewportScrollTop: midOffset,
      viewportHeight: 800,
    });

    expect(midWindow.isVirtualized).toBe(true);
    expect(midWindow.segments[0]?.kind).toBe("spacer");
    expect(midWindow.segments.some((s) => s.kind === "items" && s.start <= 75 && s.end >= 75)).toBe(
      true,
    );
    expect(midWindow.segments.at(-1)).toEqual({ kind: "items", start: 146, end: 149 });
    expect(renderedTotalHeight(midWindow.segments, midWindow.offsets)).toBe(
      midWindow.totalHeightPx,
    );

    // Near the bottom: visible slice merges seamlessly with the pinned tail into one contiguous slice.
    const bottomWindow = computeTimelineVirtualWindow({
      items,
      measuredHeights,
      viewportScrollTop: topWindow.totalHeightPx - 800,
      viewportHeight: 800,
    });

    expect(bottomWindow.segments).toHaveLength(2);
    expect(bottomWindow.segments[0]?.kind).toBe("spacer");
    expect(bottomWindow.segments[1]).toMatchObject({ kind: "items", end: 149 });
    expect(renderedTotalHeight(bottomWindow.segments, bottomWindow.offsets)).toBe(
      bottomWindow.totalHeightPx,
    );
  });

  it("keeps 0px delta stability when re-measuring unchanged rows and updates accurately on resize", () => {
    const cache = new Map<string, number>();

    const first = updateMeasuredRowHeight(cache, "msg-12", 264.4, 200);
    expect(first).toEqual({ changed: true, deltaPx: 64, nextHeight: 264 });

    const repeat = updateMeasuredRowHeight(cache, "msg-12", 264.2, 200);
    expect(repeat).toEqual({ changed: false, deltaPx: 0, nextHeight: 264 });

    const expanded = updateMeasuredRowHeight(cache, "msg-12", 340, 200);
    expect(expanded).toEqual({ changed: true, deltaPx: 76, nextHeight: 340 });

    const ignored = updateMeasuredRowHeight(cache, "msg-12", 0, 200);
    expect(ignored).toEqual({ changed: false, deltaPx: 0, nextHeight: 340 });
  });

  it("includes an off-screen focusMessageId target (and editing index) in mounted segments", () => {
    const items = makeItems(150, 200);
    const window = computeTimelineVirtualWindow({
      items,
      measuredHeights: new Map(),
      viewportScrollTop: 30_000,
      viewportHeight: 800,
      focusIndex: 18,
      editingIndex: 60,
    });

    const isMounted = (index: number) =>
      window.segments.some(
        (segment) => segment.kind === "items" && index >= segment.start && index <= segment.end,
      );

    expect(isMounted(18)).toBe(true);
    expect(isMounted(60)).toBe(true);
    expect(isMounted(149)).toBe(true);
    expect(isMounted(5)).toBe(false);
    expect(renderedTotalHeight(window.segments, window.offsets)).toBe(window.totalHeightPx);
  });

  it("estimates row heights from message length, attachments, works, OpenUI cards, and replies", () => {
    const shortUserOnly = estimateTimelineRowHeight({ contentLength: 20 });
    const withRichContent = estimateTimelineRowHeight({
      contentLength: 420,
      attachmentCount: 2,
      hasReplyRun: true,
      replyOutputTokens: 600,
      activityCount: 3,
      hasOpenUiBlock: true,
      anchoredWorkCount: 1,
      startsNewDay: true,
    });

    expect(shortUserOnly).toBeGreaterThanOrEqual(56);
    expect(withRichContent).toBeGreaterThan(shortUserOnly + 400);
  });

  it("computes scroll anchor adjustments only for off-screen rows above the viewport when not following end", () => {
    expect(
      computeScrollAnchorAdjustment({
        rowTopPx: 400,
        previousRowHeightPx: 200,
        viewportScrollTop: 1_000,
        deltaPx: 80,
        followingEnd: false,
      }),
    ).toBe(80);

    expect(
      computeScrollAnchorAdjustment({
        rowTopPx: 400,
        previousRowHeightPx: 200,
        viewportScrollTop: 1_000,
        deltaPx: 80,
        followingEnd: true,
      }),
    ).toBe(0);

    expect(
      computeScrollAnchorAdjustment({
        rowTopPx: 1_200,
        previousRowHeightPx: 200,
        viewportScrollTop: 1_000,
        deltaPx: 80,
        followingEnd: false,
      }),
    ).toBe(0);

    expect(quantizeTimelineScrollTop(599, 200)).toBe(400);
    expect(quantizeTimelineScrollTop(-10, 200)).toBe(0);
  });
});
