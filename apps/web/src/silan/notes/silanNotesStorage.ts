import type { EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanPrincipalId,
  SilanRevision,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { createReadingFolds } from "@t3tools/notes/editor/folds";
import * as Schema from "effect/Schema";

import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import type { SilanNotesSpaceFilter } from "./silanNotes.logic";
import type { SilanRestoredBlockAuthorEntry } from "./silanNotesEditing.logic";
import { SILAN_NOTES_INDEX_VIEWS, type SilanNotesIndexView } from "./silanNotesIndex.logic";

const SilanNotesIndexViewSchema = Schema.Literals(SILAN_NOTES_INDEX_VIEWS);
const ReviewedMapSchema = Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Number));
const SilanActorSchema = Schema.Literals(["client", "silan"]);
const StoredRestoredAuthorSchema = Schema.Struct({
  contentSignature: Schema.String,
  revision: Schema.Number,
  createdByPrincipalId: Schema.String,
  createdByActor: SilanActorSchema,
  updatedByPrincipalId: Schema.String,
  updatedByActor: SilanActorSchema,
  botAuthorId: Schema.optional(Schema.String),
});
const RestoredAuthorsMapSchema = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, StoredRestoredAuthorSchema),
);
type StoredRestoredAuthorsMap = typeof RestoredAuthorsMapSchema.Type;
const EMPTY_RESTORED_AUTHORS_MAP: StoredRestoredAuthorsMap = {};
const isSpaceId = Schema.is(SilanSpaceId);
const FOCUS_TITLE_EVENT = "silan-notes:focus-title";
let pendingTitleFocusPageId: string | null = null;

function restoredAuthorsStorageKey(environmentId: EnvironmentId): string {
  return `t3code:silan-notes-restored-authors:v1:${environmentId}`;
}

export function recordSilanRestoredBlockAuthor(
  environmentId: EnvironmentId,
  pageId: string,
  blockId: string,
  entry: SilanRestoredBlockAuthorEntry,
): void {
  const key = restoredAuthorsStorageKey(environmentId);
  writeLocalStorageValue(
    key,
    (prev) => ({
      ...prev,
      [pageId]: {
        ...prev[pageId],
        [blockId]: {
          contentSignature: entry.contentSignature,
          revision: entry.authorRecord.revision,
          createdByPrincipalId: entry.authorRecord.createdBy.principalId,
          createdByActor: entry.authorRecord.createdBy.actor,
          updatedByPrincipalId: entry.authorRecord.updatedBy.principalId,
          updatedByActor: entry.authorRecord.updatedBy.actor,
          ...(entry.authorRecord.botAuthorId !== undefined
            ? { botAuthorId: entry.authorRecord.botAuthorId }
            : {}),
        },
      },
    }),
    EMPTY_RESTORED_AUTHORS_MAP,
    RestoredAuthorsMapSchema,
  );
}

export function clearSilanRestoredBlockAuthors(
  environmentId: EnvironmentId,
  pageId: string,
  blockIds: readonly string[],
): void {
  if (blockIds.length === 0) return;
  const key = restoredAuthorsStorageKey(environmentId);
  writeLocalStorageValue(
    key,
    (prev) => {
      const currentPage = prev[pageId];
      if (!currentPage) return prev;
      let changed = false;
      const nextPage = { ...currentPage };
      for (const blockId of blockIds) {
        if (blockId in nextPage) {
          delete nextPage[blockId];
          changed = true;
        }
      }
      if (!changed) return prev;
      const nextAll = { ...prev };
      if (Object.keys(nextPage).length === 0) {
        delete nextAll[pageId];
      } else {
        nextAll[pageId] = nextPage;
      }
      return nextAll;
    },
    EMPTY_RESTORED_AUTHORS_MAP,
    RestoredAuthorsMapSchema,
  );
}

export function useSilanNotesRestoredAuthors(
  environmentId: EnvironmentId,
): Readonly<Record<string, Readonly<Record<string, SilanRestoredBlockAuthorEntry>>>> {
  const key = restoredAuthorsStorageKey(environmentId);
  const [stored] = useLocalStorage(key, EMPTY_RESTORED_AUTHORS_MAP, RestoredAuthorsMapSchema);
  const decoded: Record<string, Record<string, SilanRestoredBlockAuthorEntry>> = {};
  for (const [pageId, pageEntries] of Object.entries(stored)) {
    const nextPage: Record<string, SilanRestoredBlockAuthorEntry> = {};
    for (const [blockId, raw] of Object.entries(pageEntries)) {
      nextPage[blockId] = {
        contentSignature: raw.contentSignature,
        authorRecord: {
          revision: SilanRevision.make(raw.revision),
          createdBy: {
            principalId: SilanPrincipalId.make(raw.createdByPrincipalId),
            actor: raw.createdByActor,
          },
          updatedBy: {
            principalId: SilanPrincipalId.make(raw.updatedByPrincipalId),
            actor: raw.updatedByActor,
          },
          ...(raw.botAuthorId !== undefined
            ? { botAuthorId: SilanBotId.make(raw.botAuthorId) }
            : {}),
        },
      };
    }
    decoded[pageId] = nextPage;
  }
  return decoded;
}

export function requestSilanNoteTitleFocus(pageId: string): void {
  pendingTitleFocusPageId = pageId;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(FOCUS_TITLE_EVENT));
  }
}

export function takePendingSilanNoteTitleFocus(pageId: string): boolean {
  if (pendingTitleFocusPageId !== pageId) return false;
  pendingTitleFocusPageId = null;
  return true;
}

export function subscribeSilanNoteTitleFocus(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(FOCUS_TITLE_EVENT, listener);
  return () => window.removeEventListener(FOCUS_TITLE_EVENT, listener);
}

export type SilanNotesReviewedMap = typeof ReviewedMapSchema.Type;

export function useSilanNotesReviewed(environmentId: EnvironmentId) {
  const key = `t3code:silan-notes-reviewed:v1:${environmentId}`;
  const [reviewed, setReviewed] = useLocalStorage(key, {}, ReviewedMapSchema);

  const markBlocksReviewed = (
    pageId: string,
    entries: ReadonlyArray<{ readonly blockId: string; readonly revision: number }>,
  ) => {
    if (entries.length === 0) return;
    setReviewed((prev) => {
      const currentPage = prev[pageId] ?? {};
      const nextPage: Record<string, number> = { ...currentPage };
      for (const { blockId, revision } of entries) {
        nextPage[blockId] = Math.max(nextPage[blockId] ?? 0, revision);
      }
      return { ...prev, [pageId]: nextPage };
    });
    clearSilanRestoredBlockAuthors(
      environmentId,
      pageId,
      entries.map((entry) => entry.blockId),
    );
  };

  return { reviewed, markBlocksReviewed };
}

function encodeSpaceFilter(filter: SilanNotesSpaceFilter): string {
  if (filter.kind === "all") return "all";
  if (filter.kind === "other") return "other";
  return `space:${filter.spaceId}`;
}

function decodeSpaceFilter(raw: string): SilanNotesSpaceFilter {
  if (raw === "other") return { kind: "other" };
  if (raw.startsWith("space:")) {
    const candidate = raw.slice("space:".length);
    if (isSpaceId(candidate)) {
      return { kind: "space", spaceId: candidate };
    }
  }
  return { kind: "all" };
}

export function useSilanNotesIndexPrefs(environmentId: EnvironmentId | null) {
  const scope = environmentId ?? "none";
  const [rawSpaceFilter, setRawSpaceFilter] = useLocalStorage(
    `t3code:silan-note-space-filter:v1:${scope}`,
    "all",
    Schema.String,
  );
  const [view, setView] = useLocalStorage<SilanNotesIndexView, SilanNotesIndexView>(
    `t3code:silan-notes-index-view:v1:${scope}`,
    "all",
    SilanNotesIndexViewSchema,
  );

  const spaceFilter = decodeSpaceFilter(rawSpaceFilter);
  const setSpaceFilter = (next: SilanNotesSpaceFilter) => {
    setRawSpaceFilter(encodeSpaceFilter(next));
  };

  return {
    view,
    setView,
    spaceFilter,
    setSpaceFilter,
  };
}

export function loadSilanNoteReadingFolds(environmentId: EnvironmentId) {
  const key = (pageId: string) => `t3code:silan-note-folds:${environmentId}:${pageId}`;
  return createReadingFolds({
    read(pageId) {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(key(pageId)) ?? "[]");
        return Array.isArray(stored)
          ? stored.filter((id): id is string => typeof id === "string")
          : [];
      } catch {
        return [];
      }
    },
    write(pageId, ids) {
      try {
        if (ids.size) localStorage.setItem(key(pageId), JSON.stringify([...ids]));
        else localStorage.removeItem(key(pageId));
      } catch {
        // The view keeps its reading state when browser storage is unavailable.
      }
    },
  });
}
