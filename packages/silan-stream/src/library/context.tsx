import { createContext, useContext, type ReactElement } from "react";

import type { SilanToneMode } from "../types.ts";

export interface SilanStreamInteractionContextValue {
  readonly searchQuery: string;
  readonly canvasOpen: boolean;
  readonly activeFolioId: string | null;
  readonly revertedFolioIds: ReadonlySet<string>;
  readonly sentSlipIds: ReadonlySet<string>;
  readonly toneOverrides: Readonly<Record<string, SilanToneMode>>;
  readonly openAuditIds: ReadonlySet<string>;
  readonly onToggleCanvas?: ((folioId?: string) => void) | undefined;
  readonly onToneChange?: ((slipId: string, tone: SilanToneMode) => void) | undefined;
  readonly onSendSlip?:
    | ((slipId: string, draftText: string, tone: SilanToneMode) => void)
    | undefined;
  readonly onUndoSendSlip?: ((slipId: string) => void) | undefined;
  readonly onToggleAudit?: ((sourceGroupId: string) => void) | undefined;
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>();
const EMPTY_TONES: Readonly<Record<string, SilanToneMode>> = {};

export const DEFAULT_INTERACTION_CONTEXT: SilanStreamInteractionContextValue = {
  searchQuery: "",
  canvasOpen: false,
  activeFolioId: null,
  revertedFolioIds: EMPTY_SET,
  sentSlipIds: EMPTY_SET,
  toneOverrides: EMPTY_TONES,
  openAuditIds: EMPTY_SET,
};

export const SilanStreamInteractionContext = createContext<SilanStreamInteractionContextValue>(
  DEFAULT_INTERACTION_CONTEXT,
);

export function useSilanStreamInteraction(): SilanStreamInteractionContextValue {
  return useContext(SilanStreamInteractionContext);
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

interface TextSegment {
  readonly key: string;
  readonly text: string;
  readonly matched: boolean;
}

export function splitSearchHighlights(text: string, rawQuery: string): readonly TextSegment[] {
  const query = rawQuery.trim();
  if (query.length === 0 || text.length === 0) {
    return [{ key: "0:all", text, matched: false }];
  }
  const matcher = new RegExp(escapeRegExp(query), "giu");
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(matcher)) {
    const start = match.index ?? 0;
    const hit = match[0];
    if (hit.length === 0) continue;
    if (start > cursor) {
      segments.push({
        key: `${cursor}:plain`,
        text: text.slice(cursor, start),
        matched: false,
      });
    }
    segments.push({
      key: `${start}:hit`,
      text: hit,
      matched: true,
    });
    cursor = start + hit.length;
  }
  if (cursor < text.length) {
    segments.push({
      key: `${cursor}:tail`,
      text: text.slice(cursor),
      matched: false,
    });
  }
  return segments.length > 0 ? segments : [{ key: "0:all", text, matched: false }];
}

export function HighlightedText({
  text,
  query,
}: {
  readonly text: string;
  readonly query?: string | undefined;
}): ReactElement {
  const ctx = useSilanStreamInteraction();
  const activeQuery = query ?? ctx.searchQuery;
  const segments = splitSearchHighlights(text, activeQuery);
  return (
    <>
      {segments.map((seg) =>
        seg.matched ? <mark key={seg.key}>{seg.text}</mark> : <span key={seg.key}>{seg.text}</span>,
      )}
    </>
  );
}

const SILAN_FORGET_ME_NOT_PETAL_PATH =
  "M-0.4261 -0.5864C-0.4315 -0.6224 -0.4329 -0.6576 -0.4295 -0.6913C-0.4235 -0.7518 -0.4017 -0.8073 -0.3641 -0.8536C-0.3265 -0.8998 -0.2732 -0.9369 -0.2098 -0.9619C-0.1688 -0.9782 -0.1236 -0.9893 -0.0769 -0.9952C-0.0554 -0.9794 -0.0288 -0.97 0 -0.97C0.0288 -0.97 0.0554 -0.9794 0.0769 -0.9952C0.1236 -0.9893 0.1688 -0.9782 0.2098 -0.9619C0.2732 -0.9369 0.3265 -0.8998 0.3641 -0.8536C0.4017 -0.8073 0.4235 -0.7518 0.4295 -0.6913C0.4329 -0.6576 0.4315 -0.6224 0.4261 -0.5864C0.4586 -0.6027 0.4917 -0.615 0.5248 -0.6222C0.5842 -0.6351 0.6436 -0.6315 0.6993 -0.61C0.7549 -0.5886 0.8066 -0.5493 0.85 -0.4968C0.8781 -0.4628 0.9027 -0.4233 0.9227 -0.3807C0.9185 -0.3679 0.9162 -0.3542 0.9162 -0.3399C0.9162 -0.2964 0.9375 -0.258 0.9703 -0.2344C0.9791 -0.1882 0.9824 -0.1418 0.9797 -0.0977C0.9755 -0.0297 0.9567 0.0325 0.9243 0.0825C0.8919 0.1325 0.8459 0.1704 0.7902 0.1949C0.7592 0.2085 0.7252 0.2181 0.6894 0.224C0.7149 0.2499 0.7368 0.2776 0.7539 0.3068C0.7845 0.3593 0.7995 0.417 0.7963 0.4765C0.7931 0.5361 0.7717 0.5974 0.7352 0.6549C0.7115 0.6922 0.6815 0.7278 0.6472 0.7599C0.5886 0.7599 0.5394 0.7979 0.5227 0.8504C0.4815 0.8731 0.4384 0.8906 0.3957 0.9016C0.3297 0.9185 0.2648 0.9199 0.2072 0.9045C0.1495 0.8892 0.0993 0.8571 0.0589 0.8118C0.0363 0.7865 0.0167 0.7571 0 0.7248C-0.0167 0.7571 -0.0363 0.7865 -0.0589 0.8118C-0.0993 0.8571 -0.1495 0.8892 -0.2072 0.9045C-0.2648 0.9199 -0.3297 0.9185 -0.3957 0.9016C-0.4384 0.8906 -0.4815 0.8731 -0.5227 0.8504C-0.5394 0.7979 -0.5886 0.7599 -0.6466 0.7599C-0.6815 0.7278 -0.7115 0.6922 -0.7352 0.6549C-0.7717 0.5974 -0.7931 0.5361 -0.7963 0.4765C-0.7995 0.417 -0.7845 0.3593 -0.7539 0.3068C-0.7368 0.2776 -0.7149 0.2499 -0.6894 0.224C-0.7252 0.2181 -0.7592 0.2085 -0.7902 0.1949C-0.8459 0.1704 -0.8919 0.1325 -0.9243 0.0825C-0.9567 0.0325 -0.9755 -0.0297 -0.9797 -0.0977C-0.9824 -0.1418 -0.9791 -0.1882 -0.9703 -0.2344C-0.9375 -0.258 -0.9162 -0.2964 -0.9162 -0.3399C-0.9162 -0.3542 -0.9185 -0.3679 -0.9227 -0.3807C-0.9027 -0.4233 -0.8781 -0.4628 -0.85 -0.4968C-0.8066 -0.5493 -0.7549 -0.5886 -0.6993 -0.61C-0.6436 -0.6315 -0.5842 -0.6351 -0.5248 -0.6222C-0.4917 -0.615 -0.4586 -0.6027 -0.4261 -0.5864ZM0 -0.2C-0.1105 -0.2 -0.2 -0.1105 -0.2 0C-0.2 0.1105 -0.1105 0.2 0 0.2C0.1105 0.2 0.2 0.1105 0.2 0C0.2 -0.1105 0.1105 -0.2 0 -0.2Z";

export function SilanPetalIcon({
  size = 18,
  spinning = false,
}: {
  readonly size?: number | undefined;
  readonly spinning?: boolean | undefined;
}): ReactElement {
  return (
    <svg
      aria-hidden="true"
      className={spinning ? "silan-petal spin" : "silan-petal"}
      width={size}
      height={size}
      viewBox="-1.05 -1.05 2.1 2.1"
      fill="none"
    >
      <path
        d={SILAN_FORGET_ME_NOT_PETAL_PATH}
        stroke="currentColor"
        strokeWidth={size < 16 ? 0.15 : 0.12}
      />
    </svg>
  );
}
