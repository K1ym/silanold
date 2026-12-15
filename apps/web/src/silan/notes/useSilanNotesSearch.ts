import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanNoteBlockId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanFindNotePagesResult, SilanNotePage } from "@t3tools/contracts/silan/notes";
import { AsyncResult } from "effect/reactivity";
import { useContext, useEffect, useState } from "react";

import { silan } from "../../state/silan";
import type { SilanNotesSearchHit, SilanNotesSpaceDescriptor } from "./silanNotes.logic";

const FTS_SEARCH_DEBOUNCE_MS = 180;
const FTS_SEARCH_LIMIT = 24;

export interface SilanNoteMergedSearchHit extends SilanNotesSearchHit {
  readonly blockId?: SilanNoteBlockId | undefined;
  readonly snippet?: string | undefined;
}

export type SilanNoteFtsPageHit = SilanFindNotePagesResult["pages"][number];

export function isImeComposing(event: {
  readonly nativeEvent: KeyboardEvent;
  readonly keyCode?: number;
}): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export function mergeSilanNotesSearchHits(input: {
  readonly localHits: ReadonlyArray<SilanNotesSearchHit>;
  readonly ftsPages: ReadonlyArray<SilanNoteFtsPageHit>;
  readonly query: string;
  readonly summaries: ReadonlyMap<string, SilanNotePage>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, SilanNotesSpaceDescriptor>;
  readonly otherLabel: string;
  readonly untitledLabel: string;
}): ReadonlyArray<SilanNoteMergedSearchHit> {
  const ftsById = new Map<SilanWorkObjectId, SilanNoteFtsPageHit>();
  for (const page of input.ftsPages) {
    ftsById.set(page.objectId, page);
  }

  const merged: SilanNoteMergedSearchHit[] = [];
  const seen = new Set<SilanWorkObjectId>();

  for (const local of input.localHits) {
    seen.add(local.id);
    const fts = ftsById.get(local.id);
    merged.push({
      ...local,
      ...(fts?.match ? { blockId: fts.match.blockId, snippet: fts.match.snippet } : {}),
    });
  }

  const needle = input.query.trim().toLowerCase();
  for (const page of input.ftsPages) {
    if (seen.has(page.objectId)) continue;
    seen.add(page.objectId);
    const title = page.title.trim() || input.untitledLabel;
    const matchIndex = needle.length > 0 ? title.toLowerCase().indexOf(needle) : -1;
    const summary = input.summaries.get(page.objectId);
    const spaceTitle =
      summary?.spaceId !== undefined && summary.spaceId !== null
        ? input.spacesById.get(summary.spaceId)?.title
        : undefined;
    merged.push({
      id: page.objectId,
      title,
      matchStart: matchIndex >= 0 ? matchIndex : 0,
      matchEnd: matchIndex >= 0 ? matchIndex + needle.length : 0,
      spaceId: summary?.spaceId ?? null,
      pathLabel: spaceTitle ?? input.otherLabel,
      ...(page.match ? { blockId: page.match.blockId, snippet: page.match.snippet } : {}),
    });
  }

  return merged;
}

export function useSilanNotesFtsSearch(input: {
  readonly environmentId: EnvironmentId | null;
  readonly enabled: boolean;
  readonly query: string;
  readonly spaceId?: SilanSpaceId | null | undefined;
}): {
  readonly ftsPages: ReadonlyArray<SilanNoteFtsPageHit>;
  readonly searching: boolean;
} {
  const registry = useContext(RegistryContext);
  const findPagesCommand = silan.notes?.findPages;

  const trimmed = input.query.trim();
  const [state, setState] = useState<{
    readonly queryKey: string;
    readonly pages: ReadonlyArray<SilanNoteFtsPageHit>;
    readonly searching: boolean;
  }>({
    queryKey: "",
    pages: [],
    searching: false,
  });

  const queryKey =
    input.enabled &&
    input.environmentId !== null &&
    findPagesCommand !== undefined &&
    trimmed.length > 0
      ? `${input.environmentId}\0${input.spaceId ?? ""}\0${trimmed}`
      : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounced server FTS5 note search synchronized with query and space scope.
  useEffect(() => {
    if (!queryKey || input.environmentId === null || !findPagesCommand) {
      return;
    }
    let cancelled = false;
    const environmentId = input.environmentId;
    const timer = setTimeout(() => {
      setState((prev) =>
        prev.queryKey === queryKey
          ? { ...prev, searching: true }
          : { queryKey, pages: [], searching: true },
      );
      void runAtomCommand(
        registry,
        findPagesCommand,
        {
          environmentId,
          input: {
            query: trimmed,
            limit: FTS_SEARCH_LIMIT,
            ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
          },
        },
        { reportFailure: false },
      )
        .then((result) => {
          if (cancelled) return;
          if (AsyncResult.isSuccess(result)) {
            setState({ queryKey, pages: result.value.pages, searching: false });
          } else {
            setState({ queryKey, pages: [], searching: false });
          }
        })
        .catch(() => {
          if (cancelled) return;
          setState({ queryKey, pages: [], searching: false });
        });
    }, FTS_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [findPagesCommand, input.environmentId, input.spaceId, queryKey, registry, trimmed]);

  if (!queryKey || state.queryKey !== queryKey) {
    return { ftsPages: [], searching: queryKey.length > 0 };
  }
  return { ftsPages: state.pages, searching: state.searching };
}
