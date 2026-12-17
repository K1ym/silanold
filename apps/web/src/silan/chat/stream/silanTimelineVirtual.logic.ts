import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { observeResize } from "../../../lib/observeResize";

export const TIMELINE_VIRTUAL_THRESHOLD = 32;
export const TIMELINE_VIRTUAL_PINNED_TAIL = 4;
export const TIMELINE_VIRTUAL_OVERSCAN_PX = 1_200;
export const TIMELINE_ROW_GAP_PX = 24;
const TIMELINE_SCROLL_BUCKET_PX = 200;

export interface TimelineRowEstimateInput {
  readonly contentLength: number;
  readonly attachmentCount?: number | undefined;
  readonly anchoredWorkCount?: number | undefined;
  readonly anchoredCredentialRequestCount?: number | undefined;
  readonly hasReplyRun?: boolean | undefined;
  readonly replyOutputTokens?: number | undefined;
  readonly activityCount?: number | undefined;
  readonly hasOpenUiBlock?: boolean | undefined;
  readonly startsNewDay?: boolean | undefined;
  readonly isContinuationTurn?: boolean | undefined;
}

export interface TimelineVirtualItem {
  readonly id: string;
  readonly estimatedHeight: number;
}

export interface TimelineRowOffset {
  readonly top: number;
  readonly height: number;
}

export type TimelineVirtualSegment =
  | {
      readonly kind: "spacer";
      readonly key: string;
      readonly fromIndex: number;
      readonly toIndex: number;
      readonly heightPx: number;
    }
  | {
      readonly kind: "items";
      readonly start: number;
      readonly end: number;
    };

export interface TimelineVirtualWindow {
  readonly isVirtualized: boolean;
  readonly totalHeightPx: number;
  readonly mountedCount: number;
  readonly segments: ReadonlyArray<TimelineVirtualSegment>;
  readonly offsets: ReadonlyArray<TimelineRowOffset>;
}

export interface TimelineVirtualWindowInput {
  readonly items: ReadonlyArray<TimelineVirtualItem>;
  readonly measuredHeights: ReadonlyMap<string, number>;
  readonly viewportScrollTop: number;
  readonly viewportHeight: number;
  readonly overscanPx?: number | undefined;
  readonly pinnedTailCount?: number | undefined;
  readonly threshold?: number | undefined;
  readonly rowGapPx?: number | undefined;
  readonly focusIndex?: number | null | undefined;
  readonly editingIndex?: number | null | undefined;
}

export function estimateTimelineRowHeight(input: TimelineRowEstimateInput): number {
  const userLines = input.isContinuationTurn
    ? 1
    : Math.max(1, Math.min(14, Math.ceil(Math.max(0, input.contentLength) / 68)));
  let height = input.isContinuationTurn ? 44 : 52 + userLines * 24;

  if (input.startsNewDay) height += 32;
  if ((input.attachmentCount ?? 0) > 0) height += 72;

  if (input.hasReplyRun) {
    const tokenPx =
      input.replyOutputTokens !== undefined && input.replyOutputTokens > 0
        ? Math.min(720, Math.max(96, Math.round(input.replyOutputTokens * 0.45)))
        : 168;
    height += 24 + tokenPx;
    if ((input.activityCount ?? 0) > 0) height += 36;
  }

  if (input.hasOpenUiBlock) height += 148;
  if ((input.anchoredWorkCount ?? 0) > 0) height += (input.anchoredWorkCount ?? 0) * 84;
  if ((input.anchoredCredentialRequestCount ?? 0) > 0) {
    height += (input.anchoredCredentialRequestCount ?? 0) * 148;
  }

  return Math.max(56, Math.min(1_800, Math.round(height)));
}

export function updateMeasuredRowHeight(
  cache: Map<string, number>,
  id: string,
  measuredHeight: number,
  fallbackHeight: number,
): { readonly changed: boolean; readonly deltaPx: number; readonly nextHeight: number } {
  if (!Number.isFinite(measuredHeight) || measuredHeight <= 0) {
    const existing = cache.get(id) ?? fallbackHeight;
    return { changed: false, deltaPx: 0, nextHeight: existing };
  }
  const nextHeight = Math.max(1, Math.round(measuredHeight));
  const previousMeasured = cache.get(id);
  if (previousMeasured === nextHeight) {
    return { changed: false, deltaPx: 0, nextHeight };
  }
  const baseline = previousMeasured ?? Math.max(1, Math.round(fallbackHeight));
  cache.set(id, nextHeight);
  return {
    changed: true,
    deltaPx: nextHeight - baseline,
    nextHeight,
  };
}

export function quantizeTimelineScrollTop(
  scrollTop: number,
  bucketPx = TIMELINE_SCROLL_BUCKET_PX,
): number {
  if (!Number.isFinite(scrollTop) || scrollTop <= 0) return 0;
  const step = Math.max(1, Math.round(bucketPx));
  return Math.floor(scrollTop / step) * step;
}

export function computeScrollAnchorAdjustment(input: {
  readonly rowTopPx: number;
  readonly previousRowHeightPx: number;
  readonly viewportScrollTop: number;
  readonly deltaPx: number;
  readonly followingEnd: boolean;
}): number {
  if (input.followingEnd || input.deltaPx === 0) return 0;
  const previousRowBottom = input.rowTopPx + input.previousRowHeightPx;
  return previousRowBottom <= input.viewportScrollTop ? input.deltaPx : 0;
}

function findFirstIndexAtOrAfter(
  offsets: ReadonlyArray<TimelineRowOffset>,
  targetY: number,
): number {
  let lo = 0;
  let hi = offsets.length - 1;
  let answer = offsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = offsets[mid]!;
    if (entry.top + entry.height >= targetY) {
      answer = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return answer;
}

function findLastIndexAtOrBefore(
  offsets: ReadonlyArray<TimelineRowOffset>,
  targetY: number,
): number {
  let lo = 0;
  let hi = offsets.length - 1;
  let answer = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = offsets[mid]!;
    if (entry.top <= targetY) {
      answer = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return answer;
}

function mergeIndexIntervals(
  intervals: ReadonlyArray<readonly [number, number]>,
): ReadonlyArray<readonly [number, number]> {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<readonly [number, number]> = [sorted[0]!];
  for (let i = 1; i < sorted.length; i += 1) {
    const [start, end] = sorted[i]!;
    const last = merged[merged.length - 1]!;
    if (start <= last[1] + 1) {
      merged[merged.length - 1] = [last[0], Math.max(last[1], end)];
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

export function computeTimelineVirtualWindow(
  input: TimelineVirtualWindowInput,
): TimelineVirtualWindow {
  const { items, measuredHeights } = input;
  const count = items.length;
  const rowGapPx = input.rowGapPx ?? TIMELINE_ROW_GAP_PX;
  const threshold = input.threshold ?? TIMELINE_VIRTUAL_THRESHOLD;
  const overscanPx = input.overscanPx ?? TIMELINE_VIRTUAL_OVERSCAN_PX;
  const pinnedTailCount = Math.max(0, input.pinnedTailCount ?? TIMELINE_VIRTUAL_PINNED_TAIL);

  if (count === 0) {
    return {
      isVirtualized: false,
      totalHeightPx: 0,
      mountedCount: 0,
      segments: [],
      offsets: [],
    };
  }

  const offsets: TimelineRowOffset[] = new Array(count);
  let cursor = 0;
  for (let i = 0; i < count; i += 1) {
    const item = items[i]!;
    const height = measuredHeights.get(item.id) ?? Math.max(1, Math.round(item.estimatedHeight));
    offsets[i] = { top: cursor, height };
    cursor += height + (i < count - 1 ? rowGapPx : 0);
  }
  const totalHeightPx = cursor;

  if (count <= threshold) {
    return {
      isVirtualized: false,
      totalHeightPx,
      mountedCount: count,
      segments: [{ kind: "items", start: 0, end: count - 1 }],
      offsets,
    };
  }

  const safeViewportHeight = Math.max(input.viewportHeight, 600);
  const safeScrollTop = Math.max(0, input.viewportScrollTop);
  const minY = Math.max(0, safeScrollTop - overscanPx);
  const maxY = safeScrollTop + safeViewportHeight + overscanPx;

  const visStart = findFirstIndexAtOrAfter(offsets, minY);
  const visEnd = Math.max(visStart, findLastIndexAtOrBefore(offsets, maxY));

  const intervals: Array<readonly [number, number]> = [[visStart, visEnd]];

  if (pinnedTailCount > 0) {
    intervals.push([Math.max(0, count - pinnedTailCount), count - 1]);
  }
  if (
    input.focusIndex !== undefined &&
    input.focusIndex !== null &&
    input.focusIndex >= 0 &&
    input.focusIndex < count
  ) {
    intervals.push([Math.max(0, input.focusIndex - 1), Math.min(count - 1, input.focusIndex + 1)]);
  }
  if (
    input.editingIndex !== undefined &&
    input.editingIndex !== null &&
    input.editingIndex >= 0 &&
    input.editingIndex < count
  ) {
    intervals.push([input.editingIndex, input.editingIndex]);
  }

  const merged = mergeIndexIntervals(intervals);
  const segments: TimelineVirtualSegment[] = [];
  let mountedCount = 0;
  let indexCursor = 0;

  // In a flex column with gap G, replacing indices [from..to] with a single spacer
  // preserves exact scrollHeight when spacer height = sum(h_i) + (to - from) * G.
  const pushSpacer = (fromIndex: number, toIndex: number) => {
    const first = offsets[fromIndex]!;
    const last = offsets[toIndex]!;
    const heightPx = Math.max(0, last.top + last.height - first.top);
    if (heightPx > 0) {
      segments.push({
        kind: "spacer",
        key: `spacer:${fromIndex}-${toIndex}`,
        fromIndex,
        toIndex,
        heightPx,
      });
    }
  };

  for (const [start, end] of merged) {
    if (start > indexCursor) {
      pushSpacer(indexCursor, start - 1);
    }
    segments.push({ kind: "items", start, end });
    mountedCount += end - start + 1;
    indexCursor = end + 1;
  }
  if (indexCursor < count) {
    pushSpacer(indexCursor, count - 1);
  }

  return {
    isVirtualized: true,
    totalHeightPx,
    mountedCount,
    segments,
    offsets,
  };
}

interface TimelineVirtualSnapshot {
  readonly scopeKey: string | null;
  readonly offsetsById: ReadonlyMap<string, TimelineRowOffset>;
  readonly estimatedById: ReadonlyMap<string, number>;
  readonly scrolledUp: boolean;
}

const EMPTY_HEIGHTS: ReadonlyMap<string, number> = new Map();

/** Rows already mounted but not yet measured. Rows mount in the same wrapper
 *  below and above the threshold, so when a conversation crosses it the rows on
 *  screen stay mounted (no remount of the streaming tail) and are measured here. */
function timelineRowsAwaitingMeasurement<TNode>(
  registered: ReadonlyMap<string, TNode>,
  observed: ReadonlyMap<string, unknown>,
): ReadonlyArray<readonly [string, TNode]> {
  return [...registered].filter(([id]) => !observed.has(id));
}

function buildTimelineVirtualSnapshot(
  scopeKey: string | null,
  items: ReadonlyArray<TimelineVirtualItem>,
  offsets: ReadonlyArray<TimelineRowOffset>,
  scrolledUp: boolean,
): TimelineVirtualSnapshot {
  const offsetsById = new Map<string, TimelineRowOffset>();
  const estimatedById = new Map<string, number>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    offsetsById.set(item.id, offsets[i]!);
    estimatedById.set(item.id, item.estimatedHeight);
  }
  return { scopeKey, offsetsById, estimatedById, scrolledUp };
}

export function useSilanTimelineVirtualizer(input: {
  readonly scopeKey: string | null;
  readonly viewport: RefObject<HTMLDivElement | null>;
  readonly items: ReadonlyArray<TimelineVirtualItem>;
  readonly scrolledUp: boolean;
  readonly focusIndex: number | null;
  readonly editingIndex: number | null;
}) {
  const shouldVirtualize = input.items.length > TIMELINE_VIRTUAL_THRESHOLD;
  const [viewportMetrics, setViewportMetrics] = useState({ scrollTop: 0, height: 800 });
  const [scopedHeights, setScopedHeights] = useState<{
    readonly scopeKey: string | null;
    readonly map: ReadonlyMap<string, number>;
  }>(() => ({ scopeKey: input.scopeKey, map: EMPTY_HEIGHTS }));
  const measuredScopeRef = useRef<string | null>(input.scopeKey);
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const rowElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const rowUnsubscribersRef = useRef<Map<string, () => void>>(new Map());
  const latestSnapshotRef = useRef<TimelineVirtualSnapshot>({
    scopeKey: input.scopeKey,
    offsetsById: new Map(),
    estimatedById: new Map(),
    scrolledUp: false,
  });

  const measuredHeights =
    scopedHeights.scopeKey === input.scopeKey ? scopedHeights.map : EMPTY_HEIGHTS;

  const virtualWindow = shouldVirtualize
    ? computeTimelineVirtualWindow({
        items: input.items,
        measuredHeights,
        viewportScrollTop: viewportMetrics.scrollTop,
        viewportHeight: viewportMetrics.height,
        focusIndex: input.focusIndex,
        editingIndex: input.editingIndex,
      })
    : null;

  const subscribeRowElement = (id: string, node: HTMLDivElement) => {
    const unsubscribe = observeResize(node, (entries) => {
      const snap = latestSnapshotRef.current;
      if (measuredScopeRef.current !== snap.scopeKey) {
        measuredHeightsRef.current.clear();
        measuredScopeRef.current = snap.scopeKey;
      }
      const entry = entries[0];
      if (!entry) return;
      const measured = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      const prevHeight = measuredHeightsRef.current.get(id) ?? snap.estimatedById.get(id) ?? 200;
      const result = updateMeasuredRowHeight(measuredHeightsRef.current, id, measured, prevHeight);
      if (!result.changed) return;
      const viewportEl = input.viewport.current;
      const offset = snap.offsetsById.get(id);
      if (viewportEl && offset) {
        const scrollDelta = computeScrollAnchorAdjustment({
          rowTopPx: offset.top,
          previousRowHeightPx: prevHeight,
          viewportScrollTop: viewportEl.scrollTop,
          deltaPx: result.deltaPx,
          followingEnd: !snap.scrolledUp,
        });
        if (scrollDelta !== 0) viewportEl.scrollTop += scrollDelta;
      }
      setScopedHeights({ scopeKey: snap.scopeKey, map: new Map(measuredHeightsRef.current) });
    });
    rowUnsubscribersRef.current.set(id, unsubscribe);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest row offset snapshot available to observeResize callbacks without re-subscribing, and measures rows mounted before the conversation crossed the threshold
  useLayoutEffect(() => {
    if (!virtualWindow) return;
    latestSnapshotRef.current = buildTimelineVirtualSnapshot(
      input.scopeKey,
      input.items,
      virtualWindow.offsets,
      input.scrolledUp,
    );
    // Those rows keep their nodes, so their ref never fires again.
    for (const [id, node] of timelineRowsAwaitingMeasurement(
      rowElementsRef.current,
      rowUnsubscribersRef.current,
    )) {
      subscribeRowElement(id, node);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes viewport size observer via observeResize when timeline virtualization is active
  useLayoutEffect(() => {
    const el = input.viewport.current;
    if (!shouldVirtualize || !el) return;
    const unsubViewport = observeResize(el, () => {
      const scrollTop = quantizeTimelineScrollTop(el.scrollTop);
      const height = el.clientHeight || 800;
      setViewportMetrics((prev) =>
        prev.scrollTop === scrollTop && prev.height === height ? prev : { scrollTop, height },
      );
    });
    const rowUnsubscribers = rowUnsubscribersRef.current;
    return () => {
      unsubViewport();
      for (const unsub of rowUnsubscribers.values()) unsub();
      rowUnsubscribers.clear();
    };
  }, [shouldVirtualize, input.viewport]);

  const registerRow = (id: string, node: HTMLDivElement | null) => {
    const prev = rowElementsRef.current.get(id);
    if (prev && prev !== node) {
      rowUnsubscribersRef.current.get(id)?.();
      rowUnsubscribersRef.current.delete(id);
      rowElementsRef.current.delete(id);
    }
    if (node && prev !== node) {
      rowElementsRef.current.set(id, node);
      if (shouldVirtualize) subscribeRowElement(id, node);
    }
  };

  const onViewportScroll = (el: HTMLDivElement) => {
    if (!shouldVirtualize) return;
    const scrollTop = quantizeTimelineScrollTop(el.scrollTop);
    const height = el.clientHeight || 800;
    setViewportMetrics((prev) =>
      prev.scrollTop === scrollTop && prev.height === height ? prev : { scrollTop, height },
    );
  };

  return { virtualWindow, registerRow, onViewportScroll };
}

export function buildTimelineVirtualItems<
  TMessage extends {
    readonly id: string;
    readonly content: string;
    readonly createdAt: string;
    readonly attachments?: ReadonlyArray<unknown> | undefined;
  },
>(input: {
  readonly messages: ReadonlyArray<TMessage>;
  readonly getRowEstimate: (message: TMessage, index: number) => TimelineRowEstimateInput;
}): ReadonlyArray<TimelineVirtualItem> {
  if (input.messages.length <= TIMELINE_VIRTUAL_THRESHOLD) return [];
  return input.messages.map((message, index) => ({
    id: message.id,
    estimatedHeight: estimateTimelineRowHeight(input.getRowEstimate(message, index)),
  }));
}
