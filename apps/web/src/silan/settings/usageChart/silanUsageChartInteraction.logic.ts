import type { SilanUsageTimeBucket } from "../silanUsage.logic";

interface SilanUsageChartSelection {
  readonly lockedKey: string | null;
  readonly hoveredKey: string | null;
}

type SilanUsageChartSelectionAction =
  | { readonly type: "hover"; readonly key: string }
  | { readonly type: "leave" }
  | { readonly type: "click"; readonly key: string }
  | { readonly type: "scrub"; readonly key: string }
  | { readonly type: "clickOutside" }
  | { readonly type: "reset" };

export const INITIAL_SILAN_USAGE_CHART_SELECTION: SilanUsageChartSelection = {
  lockedKey: null,
  hoveredKey: null,
};

export function reduceUsageChartSelection(
  state: SilanUsageChartSelection,
  action: SilanUsageChartSelectionAction,
): SilanUsageChartSelection {
  switch (action.type) {
    case "hover":
      if (state.lockedKey !== null) return state;
      if (state.hoveredKey === action.key) return state;
      return { lockedKey: null, hoveredKey: action.key };
    case "leave":
      if (state.lockedKey !== null || state.hoveredKey === null) return state;
      return INITIAL_SILAN_USAGE_CHART_SELECTION;
    case "click":
      if (state.lockedKey === action.key) {
        return INITIAL_SILAN_USAGE_CHART_SELECTION;
      }
      return { lockedKey: action.key, hoveredKey: null };
    case "scrub":
      if (state.lockedKey === action.key && state.hoveredKey === null) return state;
      return { lockedKey: action.key, hoveredKey: null };
    case "clickOutside":
    case "reset":
      if (state.lockedKey === null && state.hoveredKey === null) return state;
      return INITIAL_SILAN_USAGE_CHART_SELECTION;
  }
}

export function isUsageChartSelectionLocked(
  buckets: ReadonlyArray<Pick<SilanUsageTimeBucket, "key">>,
  selection: SilanUsageChartSelection,
): boolean {
  return (
    selection.lockedKey !== null && buckets.some((bucket) => bucket.key === selection.lockedKey)
  );
}

export function resolveUsageChartActiveBucketIndex(
  buckets: ReadonlyArray<Pick<SilanUsageTimeBucket, "key">>,
  selection: SilanUsageChartSelection,
): number {
  if (buckets.length === 0) return 0;
  const preferredKey = selection.lockedKey ?? selection.hoveredKey;
  if (preferredKey !== null) {
    const idx = buckets.findIndex((bucket) => bucket.key === preferredKey);
    if (idx >= 0) return idx;
  }
  return buckets.length - 1;
}

export interface UsageChartPointerDragState {
  readonly activeDrag: {
    readonly pointerId: number;
    readonly startKey: string | null;
    readonly dragged: boolean;
  } | null;
  readonly suppressNextClick: boolean;
}

export const INITIAL_USAGE_CHART_POINTER_DRAG_STATE: UsageChartPointerDragState = {
  activeDrag: null,
  suppressNextClick: false,
};

export function beginUsageChartPointerDrag(
  pointerId: number,
  startKey: string | null,
): UsageChartPointerDragState {
  return {
    activeDrag: { pointerId, startKey, dragged: false },
    suppressNextClick: false,
  };
}

export function moveUsageChartPointerDrag(
  state: UsageChartPointerDragState,
  input: { readonly pointerId: number; readonly targetKey: string | null },
): {
  readonly state: UsageChartPointerDragState;
  readonly shouldCapture: boolean;
  readonly scrubKey: string | null;
} {
  const drag = state.activeDrag;
  if (drag === null || drag.pointerId !== input.pointerId || input.targetKey === null) {
    return { state, shouldCapture: false, scrubKey: null };
  }
  if (!drag.dragged && input.targetKey === drag.startKey) {
    return { state, shouldCapture: false, scrubKey: null };
  }
  return {
    state: {
      activeDrag: drag.dragged ? drag : { ...drag, dragged: true },
      suppressNextClick: false,
    },
    shouldCapture: !drag.dragged,
    scrubKey: input.targetKey,
  };
}

export function endUsageChartPointerDrag(
  state: UsageChartPointerDragState,
  input: {
    readonly pointerId: number;
    readonly eventType: "pointerup" | "pointercancel";
    readonly endedInsideChart: boolean;
    readonly onBarButton: boolean;
  },
): {
  readonly state: UsageChartPointerDragState;
  readonly clickKey: string | null;
} {
  const drag = state.activeDrag;
  if (drag === null || drag.pointerId !== input.pointerId) {
    return { state, clickKey: null };
  }
  if (drag.dragged) {
    return {
      state: {
        activeDrag: null,
        suppressNextClick: input.eventType === "pointerup" && input.endedInsideChart,
      },
      clickKey: null,
    };
  }
  const clickKey =
    input.eventType === "pointerup" &&
    input.endedInsideChart &&
    drag.startKey !== null &&
    !input.onBarButton
      ? drag.startKey
      : null;
  return {
    state: INITIAL_USAGE_CHART_POINTER_DRAG_STATE,
    clickKey,
  };
}

export function clearUsageChartClickSuppression(
  state: UsageChartPointerDragState,
): UsageChartPointerDragState {
  if (!state.suppressNextClick) return state;
  return { ...state, suppressNextClick: false };
}

export function consumeUsageChartBarClick(state: UsageChartPointerDragState): {
  readonly suppressed: boolean;
  readonly state: UsageChartPointerDragState;
} {
  if (!state.suppressNextClick) {
    return { suppressed: false, state };
  }
  return {
    suppressed: true,
    state: { ...state, suppressNextClick: false },
  };
}
