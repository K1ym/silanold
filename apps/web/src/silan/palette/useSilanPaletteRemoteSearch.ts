import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type {
  SilanSearchWorkspaceResult,
  SilanWorkspaceSearchMemoryHit,
  SilanWorkspaceSearchMessageHit,
  SilanWorkspaceSearchSpaceHit,
} from "@t3tools/contracts/silan/workspaceSearch";
import { AsyncResult } from "effect/reactivity";
import { useContext, useEffect, useState } from "react";

import { silan } from "../../state/silan";
import { searchMemoryEntriesRpcCommand } from "../her/silanHerQueries";
import type { SilanPaletteNoteHit, SilanPaletteScope } from "./silanPalette.logic";
import { searchSilanWorkspaceCommand } from "./silanPaletteCommands";

const REMOTE_SEARCH_DEBOUNCE_MS = 180;
const WORKSPACE_SEARCH_LIMIT_PER_KIND = 12;

export interface SilanPaletteRemoteHits {
  readonly ftsNotes: ReadonlyArray<SilanPaletteNoteHit>;
  readonly searchedMemories: ReadonlyArray<SilanMemoryEntry>;
  readonly workspaceMemories: ReadonlyArray<SilanWorkspaceSearchMemoryHit>;
  readonly workspaceMessages: ReadonlyArray<SilanWorkspaceSearchMessageHit>;
  readonly workspaceSpaces: ReadonlyArray<SilanWorkspaceSearchSpaceHit>;
}

const EMPTY_HITS: SilanPaletteRemoteHits = {
  ftsNotes: [],
  searchedMemories: [],
  workspaceMemories: [],
  workspaceMessages: [],
  workspaceSpaces: [],
};

function workspaceSearchResultToPaletteHits(
  result: SilanSearchWorkspaceResult,
): SilanPaletteRemoteHits {
  return {
    ftsNotes: result.notes.map((hit) => ({
      objectId: hit.objectId,
      title: hit.title,
      spaceId: hit.spaceId,
      ...(hit.blockId !== undefined && hit.snippet !== undefined
        ? { match: { blockId: hit.blockId, snippet: hit.snippet } }
        : {}),
    })),
    searchedMemories: [],
    workspaceMemories: result.memories,
    workspaceMessages: result.messages,
    workspaceSpaces: result.spaces,
  };
}

/**
 * One debounced `silan.searchWorkspace` call per query (notes, past messages, active memories,
 * spaces). Hosts that predate it fall back to the note-page finder and memory search.
 */
export function useSilanPaletteRemoteSearch(input: {
  readonly environmentId: EnvironmentId | null;
  readonly active: boolean;
  readonly scope: SilanPaletteScope;
  readonly query: string;
  readonly notesSupported: boolean;
  readonly canViewMemory: boolean;
}): SilanPaletteRemoteHits & { readonly searching: boolean } {
  const registry = useContext(RegistryContext);

  const trimmed = input.query.trim();
  const findPagesCommand = silan.notes?.findPages;
  const scopeSearchesRemote =
    input.scope === "all" ||
    input.scope === "notes" ||
    input.scope === "memories" ||
    input.scope === "topics" ||
    input.scope === "spaces";
  const wantRemote =
    input.active && input.environmentId !== null && trimmed.length > 0 && scopeSearchesRemote;
  const wantLegacyNotes =
    input.notesSupported &&
    findPagesCommand !== undefined &&
    (input.scope === "all" || input.scope === "notes");
  const wantLegacyMemories =
    input.canViewMemory && (input.scope === "all" || input.scope === "memories");

  const requestKey =
    wantRemote && input.environmentId !== null ? `${input.environmentId}\0${trimmed}` : "";

  const [state, setState] = useState<{
    readonly requestKey: string;
    readonly hits: SilanPaletteRemoteHits;
    readonly searching: boolean;
  }>({ requestKey: "", hits: EMPTY_HITS, searching: false });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounced server full-text search as the palette query changes
  useEffect(() => {
    if (!requestKey || input.environmentId === null) {
      return;
    }
    let cancelled = false;
    const environmentId = input.environmentId;

    const runLegacy = async (): Promise<SilanPaletteRemoteHits> => {
      const [ftsNotes, searchedMemories] = await Promise.all([
        wantLegacyNotes && findPagesCommand
          ? runAtomCommand(
              registry,
              findPagesCommand,
              { environmentId, input: { query: trimmed, limit: 50 } },
              { reportFailure: false },
            )
              .then((res) => (AsyncResult.isSuccess(res) ? res.value.pages : []))
              .catch(() => [])
          : Promise.resolve([]),
        wantLegacyMemories
          ? runAtomCommand(
              registry,
              searchMemoryEntriesRpcCommand,
              { environmentId, input: { query: trimmed, limit: 20 } },
              { reportFailure: false },
            )
              .then((res) => (AsyncResult.isSuccess(res) ? res.value.entries : []))
              .catch(() => [])
          : Promise.resolve([]),
      ]);
      return { ...EMPTY_HITS, ftsNotes, searchedMemories };
    };

    const timer = setTimeout(() => {
      setState((prev) =>
        prev.requestKey === requestKey
          ? { ...prev, searching: true }
          : { requestKey, hits: EMPTY_HITS, searching: true },
      );
      void runAtomCommand(
        registry,
        searchSilanWorkspaceCommand,
        {
          environmentId,
          input: { query: trimmed, limitPerKind: WORKSPACE_SEARCH_LIMIT_PER_KIND },
        },
        { reportFailure: false },
      )
        .then((res) =>
          AsyncResult.isSuccess(res) ? workspaceSearchResultToPaletteHits(res.value) : runLegacy(),
        )
        .catch(() => runLegacy())
        .then((hits) => {
          if (cancelled) return;
          setState({ requestKey, hits, searching: false });
        });
    }, REMOTE_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    findPagesCommand,
    input.environmentId,
    registry,
    requestKey,
    trimmed,
    wantLegacyMemories,
    wantLegacyNotes,
  ]);

  if (!requestKey || state.requestKey !== requestKey) {
    return { ...EMPTY_HITS, searching: requestKey.length > 0 };
  }
  return { ...state.hits, searching: state.searching };
}
