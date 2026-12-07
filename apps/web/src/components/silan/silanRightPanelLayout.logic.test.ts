import { describe, expect, it } from "vite-plus/test";

import {
  estimateInitialSilanAvailableMainWidth,
  resolveSilanRightPanelInlineBounds,
  SILAN_CHAT_COLUMN_MIN_WIDTH_PX,
  SILAN_RIGHT_PANEL_MIN_WIDTH_PX,
  SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY,
  SILAN_WIDE_REVIEW_CHAT_MIN_WIDTH_PX,
  SILAN_WIDE_REVIEW_WIDTH_PX,
} from "./silanRightPanelLayout.logic";

describe("silanRightPanelLayout.logic", () => {
  it("matches prototype defaults on 1920 and 1440 desktop landscape", () => {
    const w1920 = resolveSilanRightPanelInlineBounds(estimateInitialSilanAvailableMainWidth(1920));
    expect(w1920.defaultWidth).toBe(490);
    expect(w1920.minWidth).toBe(SILAN_RIGHT_PANEL_MIN_WIDTH_PX);
    expect(w1920.maxWidth).toBeGreaterThan(490);

    const w1440 = resolveSilanRightPanelInlineBounds(estimateInitialSilanAvailableMainWidth(1440));
    expect(w1440.defaultWidth).toBe(410);
    expect(w1440.minWidth).toBe(SILAN_RIGHT_PANEL_MIN_WIDTH_PX);
    expect(estimateInitialSilanAvailableMainWidth(1440) - w1440.maxWidth).toBeGreaterThanOrEqual(
      SILAN_CHAT_COLUMN_MIN_WIDTH_PX,
    );
  });

  it("preserves both right-panel and chat min widths on 1000px and 1024px tablet landscape with sidebar open", () => {
    for (const viewportWidth of [1000, 1024]) {
      const available = estimateInitialSilanAvailableMainWidth(viewportWidth);
      const bounds = resolveSilanRightPanelInlineBounds(available);

      expect(bounds.minWidth).toBe(SILAN_RIGHT_PANEL_MIN_WIDTH_PX);
      expect(bounds.defaultWidth).toBeGreaterThanOrEqual(SILAN_RIGHT_PANEL_MIN_WIDTH_PX);
      expect(bounds.defaultWidth).toBeLessThanOrEqual(bounds.maxWidth);
      expect(available - bounds.defaultWidth).toBeGreaterThanOrEqual(
        SILAN_CHAT_COLUMN_MIN_WIDTH_PX,
      );
      expect(available - bounds.maxWidth).toBeGreaterThanOrEqual(SILAN_CHAT_COLUMN_MIN_WIDTH_PX);
    }
  });

  it("scales gracefully on ultra-compact landscape widths without inverting min/max", () => {
    const tight = resolveSilanRightPanelInlineBounds(560);
    expect(tight.minWidth).toBeGreaterThanOrEqual(220);
    expect(tight.maxWidth).toBeGreaterThanOrEqual(tight.minWidth);
    expect(tight.defaultWidth).toBeGreaterThanOrEqual(tight.minWidth);
    expect(tight.defaultWidth).toBeLessThanOrEqual(tight.maxWidth);
  });

  it("expands to 820px Wide Review Mode on wide desktops and degrades below 1200px via SidePeek media query", () => {
    expect(SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY).toContain("max-width: 1199px");
    const wide1920 = resolveSilanRightPanelInlineBounds(
      estimateInitialSilanAvailableMainWidth(1920),
      { wideReview: true },
    );
    expect(wide1920.defaultWidth).toBe(SILAN_WIDE_REVIEW_WIDTH_PX);
    expect(wide1920.maxWidth).toBeGreaterThanOrEqual(SILAN_WIDE_REVIEW_WIDTH_PX);

    const wide1440 = resolveSilanRightPanelInlineBounds(
      estimateInitialSilanAvailableMainWidth(1440),
      { wideReview: true },
    );
    expect(wide1440.defaultWidth).toBe(SILAN_WIDE_REVIEW_WIDTH_PX);
    expect(wide1440.defaultWidth).toBeLessThanOrEqual(wide1440.maxWidth);
    expect(
      estimateInitialSilanAvailableMainWidth(1440) - wide1440.defaultWidth,
    ).toBeGreaterThanOrEqual(SILAN_WIDE_REVIEW_CHAT_MIN_WIDTH_PX);
  });
});
