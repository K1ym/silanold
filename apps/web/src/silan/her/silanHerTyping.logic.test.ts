import { IsoDateTime } from "@t3tools/contracts";
import { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type { ImeTypingEvent } from "@t3tools/contracts/silan/ime";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SILAN_HER_TYPING_FILTERS,
  SILAN_HER_TYPING_QUERY_MAX_LENGTH,
  applyTypingEventOverrides,
  buildDeleteImeEventsParams,
  buildExportImeEventsParams,
  buildListImeEventsParams,
  formatTypingDeviceLabel,
  hasActiveTypingFilters,
  mergeTypingEventPages,
  openTypingDeleteConfirm,
  resolveTypingExportFilename,
  resolveTypingTimeRangeFromIso,
  toggleTypingDeleteUnconfirmedMemories,
} from "./silanHerTyping.logic";

function makeTypingEvent(
  overrides: Partial<ImeTypingEvent> & { readonly eventId: string; readonly position: number },
): ImeTypingEvent {
  return {
    deviceSessionId: "sess-tablet-1",
    deviceLabel: "Silan IME · Lenovo TB324ZC",
    kind: "committed_text",
    scene: "chat",
    appLabel: "WeChat",
    text: "Let's meet Thursday afternoon.",
    meta: null,
    occurredAt: IsoDateTime.make("2026-12-16T07:30:00.000Z"),
    receivedAt: IsoDateTime.make("2026-12-16T07:31:00.000Z"),
    digestedMemoryId: null,
    ...overrides,
  };
}

describe("silanHerTyping.logic", () => {
  const fixedNow = new Date(2026, 11, 16, 14, 30, 0, 0);

  it("computes time range cutoffs and builds list/export filter payloads", () => {
    expect(resolveTypingTimeRangeFromIso("all", fixedNow)).toBeUndefined();
    expect(resolveTypingTimeRangeFromIso("today", fixedNow)).toBe(
      new Date(2026, 11, 16, 0, 0, 0, 0).toISOString(),
    );
    expect(resolveTypingTimeRangeFromIso("7d", fixedNow)).toBe(
      new Date(fixedNow.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
    );
    expect(resolveTypingTimeRangeFromIso("30d", fixedNow)).toBe(
      new Date(fixedNow.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString(),
    );

    expect(hasActiveTypingFilters(DEFAULT_SILAN_HER_TYPING_FILTERS)).toBe(false);

    const activeFilters = {
      query: `  ${"a".repeat(SILAN_HER_TYPING_QUERY_MAX_LENGTH + 20)}  `,
      deviceSessionId: "sess-tablet-1",
      scene: "chat" as const,
      timeRange: "7d" as const,
    };
    expect(hasActiveTypingFilters(activeFilters)).toBe(true);

    const listParams = buildListImeEventsParams(activeFilters, fixedNow, { before: 42, limit: 25 });
    expect(listParams).toEqual({
      query: "a".repeat(SILAN_HER_TYPING_QUERY_MAX_LENGTH),
      deviceSessionId: "sess-tablet-1",
      scene: "chat",
      from: new Date(fixedNow.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
      before: 42,
      limit: 25,
    });

    const exportParams = buildExportImeEventsParams("markdown", activeFilters, fixedNow);
    expect(exportParams).toEqual({
      format: "markdown",
      query: "a".repeat(SILAN_HER_TYPING_QUERY_MAX_LENGTH),
      deviceSessionId: "sess-tablet-1",
      scene: "chat",
      from: new Date(fixedNow.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
  });

  it("resolves export filenames from server responses or date-stamped fallbacks", () => {
    expect(
      resolveTypingExportFilename({
        serverFilename: "silan-ime-typing-2026-12-16.json",
        format: "json",
      }),
    ).toBe("silan-ime-typing-2026-12-16.json");

    expect(
      resolveTypingExportFilename({
        serverFilename: "../nested/export-copy",
        format: "markdown",
      }),
    ).toBe("export-copy.md");

    expect(
      resolveTypingExportFilename({
        serverFilename: "   ",
        format: "json",
        exportedAt: "2026-12-16T08:00:00.000Z",
      }),
    ).toBe("silan-ime-typing-2026-12-16.json");

    expect(
      resolveTypingExportFilename({
        format: "markdown",
        now: new Date("2026-12-15T12:00:00.000Z"),
      }),
    ).toBe("silan-ime-typing-2026-12-15.md");
  });

  it("gates and transitions filtered and clear-all delete confirm state", () => {
    // Filtered delete is blocked when no filters are active or nothing matches.
    expect(
      openTypingDeleteConfirm({
        mode: "filtered",
        filters: DEFAULT_SILAN_HER_TYPING_FILTERS,
        matchingCount: 5,
        hasAnyEvents: true,
      }),
    ).toBeNull();
    expect(
      openTypingDeleteConfirm({
        mode: "filtered",
        filters: { ...DEFAULT_SILAN_HER_TYPING_FILTERS, scene: "email" },
        matchingCount: 0,
        hasAnyEvents: true,
      }),
    ).toBeNull();

    // Clear all is blocked when there are no events at all.
    expect(
      openTypingDeleteConfirm({
        mode: "all",
        filters: DEFAULT_SILAN_HER_TYPING_FILTERS,
        matchingCount: 0,
        hasAnyEvents: false,
      }),
    ).toBeNull();

    const filteredFilters = { ...DEFAULT_SILAN_HER_TYPING_FILTERS, scene: "chat" as const };
    const openedFiltered = openTypingDeleteConfirm({
      mode: "filtered",
      filters: filteredFilters,
      matchingCount: 12,
      hasAnyEvents: true,
    });
    expect(openedFiltered).toEqual({
      mode: "filtered",
      matchingCount: 12,
      deleteUnconfirmedMemories: false,
    });

    const toggled = toggleTypingDeleteUnconfirmedMemories(openedFiltered, true);
    expect(toggled).toEqual({
      mode: "filtered",
      matchingCount: 12,
      deleteUnconfirmedMemories: true,
    });
    expect(toggleTypingDeleteUnconfirmedMemories(null, true)).toBeNull();

    expect(buildDeleteImeEventsParams(toggled!, filteredFilters, fixedNow)).toEqual({
      scene: "chat",
      deleteUnconfirmedMemories: true,
    });
    expect(
      buildDeleteImeEventsParams(toggled!, DEFAULT_SILAN_HER_TYPING_FILTERS, fixedNow),
    ).toBeNull();

    const openedAll = openTypingDeleteConfirm({
      mode: "all",
      filters: DEFAULT_SILAN_HER_TYPING_FILTERS,
      matchingCount: 20,
      hasAnyEvents: true,
    });
    expect(buildDeleteImeEventsParams(openedAll!, filteredFilters, fixedNow)).toEqual({
      all: true,
    });
  });

  it("formats fallback device labels, merges paginated pages, and applies local row overrides", () => {
    expect(formatTypingDeviceLabel("Silan IME · Pixel 9", "sess-12345678", "Unknown device")).toBe(
      "Silan IME · Pixel 9",
    );
    expect(formatTypingDeviceLabel(null, "sess-12345678", "Unknown device")).toBe(
      "Unknown device (sess-1)",
    );

    const first = makeTypingEvent({ eventId: "evt-1", position: 2 });
    const second = makeTypingEvent({ eventId: "evt-2", position: 1 });
    expect(mergeTypingEventPages([first], [first, second]).map((e) => e.eventId)).toEqual([
      "evt-1",
      "evt-2",
    ]);

    const memId = SilanMemoryId.make("m".repeat(32));
    const applied = applyTypingEventOverrides([first, second], {
      promotedMemoryByEventId: new Map([["evt-1", memId]]),
      deletedEventIds: new Set(["evt-2"]),
    });
    expect(applied).toHaveLength(1);
    expect(applied[0]?.eventId).toBe("evt-1");
    expect(applied[0]?.digestedMemoryId).toBe(memId);
  });
});
