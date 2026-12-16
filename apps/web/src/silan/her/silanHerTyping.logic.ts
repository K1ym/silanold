// @effect-diagnostics globalDate:off -- Time range filters ("today", "7d", "30d") and fallback export date slugs follow the user's calendar.
import { IsoDateTime } from "@t3tools/contracts";
import type { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type {
  ImeAppScene,
  ImeTypingEvent,
  ImeTypingExportFormat,
  SilanImeDeleteEventsInput,
  SilanImeExportEventsInput,
  SilanImeListEventsInput,
} from "@t3tools/contracts/silan/ime";

const DAY_MS = 24 * 60 * 60 * 1000;

const SILAN_HER_TYPING_PAGE_SIZE = 50;
export const SILAN_HER_TYPING_QUERY_MAX_LENGTH = 200;

export const SILAN_HER_TYPING_SCENES: ReadonlyArray<ImeAppScene> = [
  "chat",
  "email",
  "note",
  "code",
  "browser",
  "general",
];

export type SilanHerTypingTimeRange = "all" | "today" | "7d" | "30d";
export type SilanHerTypingSceneFilter = "all" | ImeAppScene;

export interface SilanHerTypingFilters {
  readonly query: string;
  readonly deviceSessionId: string;
  readonly scene: SilanHerTypingSceneFilter;
  readonly timeRange: SilanHerTypingTimeRange;
}

export const DEFAULT_SILAN_HER_TYPING_FILTERS: SilanHerTypingFilters = {
  query: "",
  deviceSessionId: "all",
  scene: "all",
  timeRange: "all",
};

export type SilanHerTypingDeleteConfirmMode = "filtered" | "all";

export interface SilanHerTypingDeleteConfirmState {
  readonly mode: SilanHerTypingDeleteConfirmMode;
  readonly matchingCount: number;
  readonly deleteUnconfirmedMemories: boolean;
}

export function resolveTypingTimeRangeFromIso(
  timeRange: SilanHerTypingTimeRange,
  now: Date,
): IsoDateTime | undefined {
  switch (timeRange) {
    case "all":
      return undefined;
    case "today": {
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      return IsoDateTime.make(startOfDay.toISOString());
    }
    case "7d":
      return IsoDateTime.make(new Date(now.getTime() - 7 * DAY_MS).toISOString());
    case "30d":
      return IsoDateTime.make(new Date(now.getTime() - 30 * DAY_MS).toISOString());
  }
}

export function hasActiveTypingFilters(filters: SilanHerTypingFilters): boolean {
  return (
    filters.query.trim().length > 0 ||
    filters.deviceSessionId !== "all" ||
    filters.scene !== "all" ||
    filters.timeRange !== "all"
  );
}

function buildTypingFilterPayload(
  filters: SilanHerTypingFilters,
  now: Date,
): {
  readonly query?: string;
  readonly deviceSessionId?: string;
  readonly scene?: ImeAppScene;
  readonly from?: IsoDateTime;
} {
  const trimmedQuery = filters.query.trim().slice(0, SILAN_HER_TYPING_QUERY_MAX_LENGTH);
  const from = resolveTypingTimeRangeFromIso(filters.timeRange, now);
  return {
    ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
    ...(filters.deviceSessionId !== "all" && filters.deviceSessionId.trim().length > 0
      ? { deviceSessionId: filters.deviceSessionId.trim() }
      : {}),
    ...(filters.scene !== "all" ? { scene: filters.scene } : {}),
    ...(from !== undefined ? { from } : {}),
  };
}

export function buildListImeEventsParams(
  filters: SilanHerTypingFilters,
  now: Date,
  options?: {
    readonly before?: number | undefined;
    readonly limit?: number | undefined;
  },
): SilanImeListEventsInput {
  return {
    ...buildTypingFilterPayload(filters, now),
    ...(options?.before !== undefined ? { before: options.before } : {}),
    limit: options?.limit ?? SILAN_HER_TYPING_PAGE_SIZE,
  };
}

export function buildExportImeEventsParams(
  format: ImeTypingExportFormat,
  filters: SilanHerTypingFilters,
  now: Date,
): SilanImeExportEventsInput {
  return {
    format,
    ...buildTypingFilterPayload(filters, now),
  };
}

export function openTypingDeleteConfirm(input: {
  readonly mode: SilanHerTypingDeleteConfirmMode;
  readonly filters: SilanHerTypingFilters;
  readonly matchingCount: number;
  readonly hasAnyEvents: boolean;
}): SilanHerTypingDeleteConfirmState | null {
  if (input.mode === "filtered") {
    if (!hasActiveTypingFilters(input.filters) || input.matchingCount <= 0) {
      return null;
    }
    return {
      mode: "filtered",
      matchingCount: input.matchingCount,
      deleteUnconfirmedMemories: false,
    };
  }
  if (!input.hasAnyEvents) {
    return null;
  }
  return {
    mode: "all",
    matchingCount: input.matchingCount,
    deleteUnconfirmedMemories: false,
  };
}

export function toggleTypingDeleteUnconfirmedMemories(
  state: SilanHerTypingDeleteConfirmState | null,
  checked: boolean,
): SilanHerTypingDeleteConfirmState | null {
  if (state === null) return null;
  return {
    ...state,
    deleteUnconfirmedMemories: checked,
  };
}

export function buildDeleteImeEventsParams(
  confirm: SilanHerTypingDeleteConfirmState,
  filters: SilanHerTypingFilters,
  now: Date,
): SilanImeDeleteEventsInput | null {
  const cascade = confirm.deleteUnconfirmedMemories ? { deleteUnconfirmedMemories: true } : {};
  if (confirm.mode === "all") {
    return {
      all: true,
      ...cascade,
    };
  }
  if (!hasActiveTypingFilters(filters)) {
    return null;
  }
  return {
    ...buildTypingFilterPayload(filters, now),
    ...cascade,
  };
}

export function resolveTypingExportFilename(input: {
  readonly serverFilename?: string | undefined;
  readonly format: ImeTypingExportFormat;
  readonly exportedAt?: string | undefined;
  readonly now?: Date | undefined;
}): string {
  const ext = input.format === "json" ? "json" : "md";
  const rawServer = input.serverFilename?.trim();
  if (rawServer) {
    const basename = rawServer
      .split(/[\\/]+/)
      .filter((part) => part.length > 0)
      .at(-1);
    if (basename && basename !== "." && basename !== "..") {
      return basename.toLowerCase().endsWith(`.${ext}`) ? basename : `${basename}.${ext}`;
    }
  }
  const isoMatch = input.exportedAt?.match(/^(\d{4}-\d{2}-\d{2})/);
  const dateSlug = isoMatch?.[1] ?? (input.now ?? new Date()).toISOString().slice(0, 10);
  return `silan-ime-typing-${dateSlug}.${ext}`;
}

export function formatTypingDeviceLabel(
  deviceLabel: string | null,
  deviceSessionId: string,
  fallbackLabel: string,
): string {
  const trimmed = deviceLabel?.trim();
  if (trimmed) return trimmed;
  const shortId = deviceSessionId.trim().slice(0, 6);
  return shortId ? `${fallbackLabel} (${shortId})` : fallbackLabel;
}

export function mergeTypingEventPages(
  firstPage: ReadonlyArray<ImeTypingEvent>,
  extraEvents: ReadonlyArray<ImeTypingEvent>,
): ReadonlyArray<ImeTypingEvent> {
  if (extraEvents.length === 0) return firstPage;
  const seen = new Set(firstPage.map((event) => event.eventId));
  return [...firstPage, ...extraEvents.filter((event) => !seen.has(event.eventId))];
}

export function applyTypingEventOverrides(
  events: ReadonlyArray<ImeTypingEvent>,
  overrides: {
    readonly promotedMemoryByEventId: ReadonlyMap<string, SilanMemoryId>;
    readonly deletedEventIds: ReadonlySet<string>;
  },
): ReadonlyArray<ImeTypingEvent> {
  const { promotedMemoryByEventId, deletedEventIds } = overrides;
  if (promotedMemoryByEventId.size === 0 && deletedEventIds.size === 0) {
    return events;
  }
  const result: ImeTypingEvent[] = [];
  for (const event of events) {
    if (deletedEventIds.has(event.eventId)) continue;
    const promotedId = promotedMemoryByEventId.get(event.eventId);
    if (promotedId !== undefined && event.digestedMemoryId === null) {
      result.push({ ...event, digestedMemoryId: promotedId });
    } else {
      result.push(event);
    }
  }
  return result;
}
