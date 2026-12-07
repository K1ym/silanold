export const SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY =
  "(max-width: 1199px), (orientation: portrait)";

export const SILAN_RIGHT_PANEL_MIN_WIDTH_PX = 300;
export const SILAN_CHAT_COLUMN_MIN_WIDTH_PX = 340;
export const SILAN_WIDE_REVIEW_WIDTH_PX = 820;
export const SILAN_WIDE_REVIEW_CHAT_MIN_WIDTH_PX = 320;
const SILAN_RIGHT_PANEL_MAX_WIDTH_FRACTION = 0.7;

export interface SilanRightPanelInlineBounds {
  readonly defaultWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
}

export function estimateInitialSilanAvailableMainWidth(viewportWidth: number): number {
  const safeWidth = Math.max(320, Math.floor(viewportWidth));
  if (safeWidth < 640) return safeWidth;
  if (safeWidth < 960) return Math.max(320, safeWidth - 12);
  if (safeWidth < 1800) return Math.max(320, safeWidth - 44 - 244 - 4 - 8);
  if (safeWidth < 2300) return Math.max(320, safeWidth - 48 - 260 - 5 - 8);
  return Math.max(320, safeWidth - 48 - 280 - 5 - 8);
}

export function resolveSilanRightPanelInlineBounds(
  availableMainWidth: number,
  options?: { readonly wideReview?: boolean | undefined },
): SilanRightPanelInlineBounds {
  const safeAvailable = Math.max(0, Math.floor(availableMainWidth));
  const combinedMinimum = SILAN_RIGHT_PANEL_MIN_WIDTH_PX + SILAN_CHAT_COLUMN_MIN_WIDTH_PX;
  const isTight = safeAvailable > 0 && safeAvailable < combinedMinimum;

  const minWidth = isTight
    ? Math.max(220, Math.floor(safeAvailable * 0.44))
    : SILAN_RIGHT_PANEL_MIN_WIDTH_PX;
  const siblingMin = isTight
    ? Math.max(260, safeAvailable - minWidth)
    : SILAN_CHAT_COLUMN_MIN_WIDTH_PX;

  const fractionCap = Math.floor(safeAvailable * SILAN_RIGHT_PANEL_MAX_WIDTH_FRACTION);
  const siblingCap = safeAvailable - siblingMin;
  const standardMaxWidth = Math.max(minWidth, Math.min(fractionCap, siblingCap));

  if (options?.wideReview === true) {
    const wideChatFloor = isTight ? siblingMin : SILAN_WIDE_REVIEW_CHAT_MIN_WIDTH_PX;
    const wideMaxWidth = Math.max(standardMaxWidth, safeAvailable - wideChatFloor);
    const defaultWidth = Math.min(wideMaxWidth, Math.max(minWidth, SILAN_WIDE_REVIEW_WIDTH_PX));
    return { defaultWidth, minWidth, maxWidth: wideMaxWidth };
  }

  let preferredDefault: number;
  if (safeAvailable >= 1400) {
    preferredDefault = 490;
  } else if (safeAvailable >= 980) {
    preferredDefault = 410;
  } else {
    preferredDefault = Math.round(safeAvailable * 0.46);
  }

  const defaultWidth = Math.min(standardMaxWidth, Math.max(minWidth, preferredDefault));
  return { defaultWidth, minWidth, maxWidth: standardMaxWidth };
}
