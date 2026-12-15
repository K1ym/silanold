import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanFindNotePagesResult } from "@t3tools/contracts/silan/notes";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
  BotIcon,
  ChevronRightIcon,
  InboxIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  PlusIcon,
  SettingsIcon,
  SquarePenIcon,
  UsersIcon,
} from "lucide-react";
import { useContext, useEffect, useState } from "react";

import { PierreEntryIcon } from "../../components/chat/PierreEntryIcon";
import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { hasSpecificPierreIconForFileName } from "../../pierre-icons";
import { silan } from "../../state/silan";
import { SilanBotAvatar } from "../bots/SilanBotAvatar";
import { searchMemoryEntriesRpcCommand } from "../her/silanHerQueries";
import { SilanQuarterGlyph } from "../onboarding/SilanBrandMarks";
import { GlideMenu } from "../settings/GlideMenu";
import { resolveSpaceNoteIconPath } from "../spaces/silanSpaces.logic";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import {
  splitSearchHighlightSegments,
  type SilanPaletteGroup,
  type SilanPaletteRow,
  type SilanPaletteScope,
} from "./silanPalette.logic";

const REMOTE_SEARCH_DEBOUNCE_MS = 180;

type FtsNotePageHit = SilanFindNotePagesResult["pages"][number];

export function useSilanPaletteRemoteSearch(input: {
  readonly environmentId: EnvironmentId | null;
  readonly active: boolean;
  readonly scope: SilanPaletteScope;
  readonly query: string;
  readonly notesSupported: boolean;
  readonly canViewMemory: boolean;
}): {
  readonly ftsNotes: ReadonlyArray<FtsNotePageHit>;
  readonly searchedMemories: ReadonlyArray<SilanMemoryEntry>;
  readonly searching: boolean;
} {
  const registry = useContext(RegistryContext);

  const trimmed = input.query.trim();
  const findPagesCommand = silan.notes?.findPages;
  const wantNotes =
    input.active &&
    input.environmentId !== null &&
    trimmed.length > 0 &&
    input.notesSupported &&
    findPagesCommand !== undefined &&
    (input.scope === "all" || input.scope === "notes");
  const wantMemories =
    input.active &&
    input.environmentId !== null &&
    trimmed.length > 0 &&
    input.canViewMemory &&
    (input.scope === "all" || input.scope === "memories");

  const requestKey =
    (wantNotes || wantMemories) && input.environmentId !== null
      ? `${input.environmentId}\0${wantNotes ? "1" : "0"}\0${wantMemories ? "1" : "0"}\0${trimmed}`
      : "";

  const [state, setState] = useState<{
    readonly requestKey: string;
    readonly ftsNotes: ReadonlyArray<FtsNotePageHit>;
    readonly searchedMemories: ReadonlyArray<SilanMemoryEntry>;
    readonly searching: boolean;
  }>({
    requestKey: "",
    ftsNotes: [],
    searchedMemories: [],
    searching: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Concurrently fetches server FTS5 notes and memory matches as the palette query changes.
  useEffect(() => {
    if (!requestKey || input.environmentId === null) {
      return;
    }
    let cancelled = false;
    const environmentId = input.environmentId;
    const timer = setTimeout(() => {
      setState((prev) =>
        prev.requestKey === requestKey
          ? { ...prev, searching: true }
          : { requestKey, ftsNotes: [], searchedMemories: [], searching: true },
      );

      const notesPromise: Promise<ReadonlyArray<FtsNotePageHit>> =
        wantNotes && findPagesCommand
          ? runAtomCommand(
              registry,
              findPagesCommand,
              {
                environmentId,
                input: { query: trimmed, limit: 50 },
              },
              { reportFailure: false },
            )
              .then((res) => (AsyncResult.isSuccess(res) ? res.value.pages : []))
              .catch(() => [])
          : Promise.resolve([]);

      const memoriesPromise: Promise<ReadonlyArray<SilanMemoryEntry>> = wantMemories
        ? runAtomCommand(
            registry,
            searchMemoryEntriesRpcCommand,
            {
              environmentId,
              input: { query: trimmed, limit: 20 },
            },
            { reportFailure: false },
          )
            .then((res) => (AsyncResult.isSuccess(res) ? res.value.entries : []))
            .catch(() => [])
        : Promise.resolve([]);

      void Promise.all([notesPromise, memoriesPromise]).then(([ftsNotes, searchedMemories]) => {
        if (cancelled) return;
        setState({ requestKey, ftsNotes, searchedMemories, searching: false });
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
    wantMemories,
    wantNotes,
  ]);

  if (!requestKey || state.requestKey !== requestKey) {
    return { ftsNotes: [], searchedMemories: [], searching: requestKey.length > 0 };
  }
  return {
    ftsNotes: state.ftsNotes,
    searchedMemories: state.searchedMemories,
    searching: state.searching,
  };
}

function HighlightedText({ text, query }: { readonly text: string; readonly query: string }) {
  const segments = splitSearchHighlightSegments(text, query);
  return (
    <>
      {segments.map((segment) =>
        segment.matched ? (
          <mark
            key={`${segment.offset}:m`}
            data-silan-palette-mark=""
            className="bg-transparent font-medium text-primary"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={`${segment.offset}:t`}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export function SilanPaletteResultsList({
  groups,
  query,
  clampedActiveIndex,
  isChineseLocale,
  groupHeading,
  botStatusLabel,
  onHoverIndex,
  onExecuteRow,
}: {
  readonly groups: ReadonlyArray<SilanPaletteGroup>;
  readonly query: string;
  readonly clampedActiveIndex: number;
  readonly isChineseLocale: boolean;
  readonly groupHeading: (groupId: SilanPaletteGroup["id"]) => string;
  readonly botStatusLabel: (status: "idle" | "work" | "wait" | "err") => string;
  readonly onHoverIndex: (index: number) => void;
  readonly onExecuteRow: (row: SilanPaletteRow, openInRightPanel: boolean) => void;
}) {
  const gt = useGT();
  let runningRowIndex = -1;

  return (
    <GlideMenu
      role="listbox"
      aria-label={gt("Command palette results")}
      itemSelector="[data-silan-palette-row]"
      skipActiveSelector="[data-highlighted]"
      className="min-h-0 flex-1 overflow-y-auto p-1.5 sm:px-2 sm:pt-2 sm:pb-2.5"
    >
      {groups.length === 0 ? (
        <div className="px-3 py-8 text-center text-xs text-muted-foreground sm:text-sm">
          <T>No matches</T>
        </div>
      ) : (
        groups.map((group) => (
          <div key={group.id} className="flex flex-col gap-0.5">
            <div className="px-2.5 pt-2 pb-1 text-xs text-muted-foreground">
              {groupHeading(group.id)}
            </div>
            {group.rows.map((row) => {
              runningRowIndex += 1;
              const rowIndex = runningRowIndex;
              const isHighlighted = rowIndex === clampedActiveIndex;

              return (
                <button
                  key={row.key}
                  type="button"
                  role="option"
                  aria-selected={isHighlighted}
                  data-silan-palette-row=""
                  data-highlighted={isHighlighted ? "" : undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerEnter={() => onHoverIndex(rowIndex)}
                  onClick={(event) => onExecuteRow(row, event.metaKey || event.ctrlKey)}
                >
                  <PaletteRowContent
                    row={row}
                    query={query}
                    isHighlighted={isHighlighted}
                    isChineseLocale={isChineseLocale}
                    botStatusLabel={botStatusLabel}
                  />
                </button>
              );
            })}
          </div>
        ))
      )}
    </GlideMenu>
  );
}

export function SilanPaletteFooter({
  submode,
  onBackToSearch,
}: {
  readonly submode: "search" | "move" | "create-space" | "create-and-move";
  readonly onBackToSearch: () => void;
}) {
  const gt = useGT();
  return (
    <div
      data-silan-palette-footer=""
      className="hidden items-center gap-4 px-4 text-xs text-muted-foreground sm:flex"
    >
      {submode === "search" ? (
        <>
          <span className="inline-flex items-center gap-1">
            <kbd data-silan-palette-kbd="">↑↓</kbd>
            <T>Select</T>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd data-silan-palette-kbd="">↵</kbd>
            <T>Open</T>
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd data-silan-palette-kbd="">⌘↵</kbd>
            {gt("Open in side panel", { $context: "silan command palette footer" })}
          </span>
          <span className="ms-auto inline-flex items-center gap-1">
            <kbd data-silan-palette-kbd="">Tab</kbd>
            <T>Switch scope</T>
          </span>
        </>
      ) : (
        <>
          <span className="inline-flex items-center gap-1">
            <kbd data-silan-palette-kbd="">↵</kbd>
            {submode === "move" ? <T>Move</T> : <T>Create</T>}
          </span>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onBackToSearch}
            className="ms-auto inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <kbd data-silan-palette-kbd="">⌫</kbd>
            {gt("Back", { $context: "silan command palette footer" })}
          </button>
        </>
      )}
    </div>
  );
}

function PaletteRowContent(input: {
  readonly row: SilanPaletteRow;
  readonly query: string;
  readonly isHighlighted: boolean;
  readonly isChineseLocale: boolean;
  readonly botStatusLabel: (status: "idle" | "work" | "wait" | "err") => string;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const { row, query, isHighlighted, isChineseLocale, botStatusLabel } = input;
  const rowIconClass = cn(
    "size-4 shrink-0",
    isHighlighted ? "text-primary" : "text-muted-foreground",
  );

  switch (row.kind) {
    case "create-space":
      return (
        <>
          <PlusIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="font-medium">
            <T>New space…</T>
          </span>
          {row.prefillTitle ? (
            <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
              {gt('Name it "{title}"', { title: row.prefillTitle })}
            </span>
          ) : null}
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "enter-move-space":
      return (
        <>
          <ArrowRightIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="hidden sm:inline">
            <T>Move current topic to space…</T>
          </span>
          <span className="sm:hidden">
            <T>Move to space…</T>
          </span>
          <span className="ms-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
            <span className="hidden sm:inline">
              <T>Choose space</T>
            </span>
            <ChevronRightIcon className="size-3" aria-hidden="true" />
          </span>
        </>
      );

    case "space":
      return (
        <>
          <SilanSpaceSeal
            space={{ id: row.spaceId, title: row.title }}
            size="sm"
            state={row.waitingCount > 0 ? "wait" : "idle"}
          />
          <span className="min-w-0 truncate">
            <HighlightedText text={row.title} query={query} />
          </span>
          <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">
            {gt("{topicCount} topics · {noteCount} notes", {
              topicCount: row.topicCount,
              noteCount: row.noteCount,
            })}
          </span>
          <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            <span className="sm:hidden">
              <T>Space</T>
            </span>
            {row.waitingCount > 0 ? (
              <span data-silan-palette-ochre="" className="hidden font-medium sm:inline">
                {gt("{count} waiting", { count: row.waitingCount })}
              </span>
            ) : null}
          </span>
        </>
      );

    case "topic": {
      const topicTitle = row.title || gt("Untitled conversation");
      return (
        <>
          <MessageCircleIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="min-w-0 truncate">
            <HighlightedText text={topicTitle} query={query} />
          </span>
          <span className="ms-auto inline-flex max-w-44 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Topic</T>
            </span>
            {row.spaceTitle ? (
              <span className="hidden min-w-0 items-center gap-1.5 sm:inline-flex">
                <SilanSpaceSeal space={{ id: row.spaceId, title: row.spaceTitle }} size="2xs" />
                <span className="truncate">{row.spaceTitle}</span>
              </span>
            ) : (
              <span className="hidden sm:inline">
                <T>Other topics</T>
              </span>
            )}
          </span>
        </>
      );
    }

    case "note": {
      const noteTitle = row.title || gt("Untitled");
      const iconPath = resolveSpaceNoteIconPath(
        noteTitle,
        row.noteKind,
        hasSpecificPierreIconForFileName,
      );
      return (
        <>
          <PierreEntryIcon
            pathValue={iconPath}
            kind="file"
            theme={resolvedTheme}
            className="size-4 shrink-0"
          />
          <span className="min-w-0 flex-1 truncate">
            {isChineseLocale ? (
              <>
                {"《"}
                <HighlightedText text={noteTitle} query={query} />
                {"》"}
              </>
            ) : (
              <HighlightedText text={noteTitle} query={query} />
            )}
            {row.snippet ? (
              <span className="ms-2 hidden text-xs text-muted-foreground sm:inline">
                <HighlightedText text={row.snippet} query={query} />
              </span>
            ) : null}
          </span>
          <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Note</T>
            </span>
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              {row.spaceTitle ? (
                <>
                  <SilanSpaceSeal space={{ id: row.spaceId, title: row.spaceTitle }} size="2xs" />
                  <span className="max-w-28 truncate">{row.spaceTitle}</span>
                  <span>·</span>
                </>
              ) : null}
              <kbd data-silan-palette-kbd="">⌘↵</kbd>
              <T>Side panel</T>
            </span>
          </span>
        </>
      );
    }

    case "memory":
      return (
        <>
          <SilanQuarterGlyph size={16} className={rowIconClass} />
          <span className="min-w-0 flex-1 truncate">
            <HighlightedText text={row.summary || row.body} query={query} />
            {row.snippet ? (
              <span className="ms-2 hidden text-xs text-muted-foreground sm:inline">
                <HighlightedText text={row.snippet} query={query} />
              </span>
            ) : null}
          </span>
          <span className="ms-auto inline-flex max-w-44 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {row.spaceTitle ? (
              <span className="hidden min-w-0 items-center gap-1.5 sm:inline-flex">
                <SilanSpaceSeal space={{ id: row.spaceId, title: row.spaceTitle }} size="2xs" />
                <span className="truncate">{row.spaceTitle}</span>
              </span>
            ) : (
              <span>
                <T context="silan command palette memory badge">Memory</T>
              </span>
            )}
          </span>
        </>
      );

    case "create-bot":
      return (
        <>
          <PlusIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="font-medium">
            <T>Create a Bot</T>
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "draft-bot":
      return (
        <>
          <BotIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="min-w-0 truncate">
            <T>Draft a Bot…</T>
          </span>
          <span className="ms-auto hidden shrink-0 text-xs text-muted-foreground sm:inline">
            <T>In-chat draft</T>
          </span>
        </>
      );

    case "bot-template": {
      const templateName = isChineseLocale ? row.nameZh : row.nameEn;
      const templateSummary = isChineseLocale ? row.summaryZh : row.summaryEn;
      return (
        <>
          <SilanBotAvatar seed={row.avatarSeed} size={21} />
          <span className="shrink-0 font-medium">
            <HighlightedText text={templateName} query={query} />
          </span>
          <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
            <HighlightedText text={templateSummary} query={query} />
          </span>
          <span className="ms-auto shrink-0 rounded bg-silan-mist px-1.5 py-0.5 text-2xs text-muted-foreground">
            <T>Template</T>
          </span>
        </>
      );
    }

    case "bot":
      return (
        <>
          <SilanBotAvatar
            seed={row.avatarSeed}
            state={
              row.status === "wait"
                ? "needsYou"
                : row.status === "work"
                  ? "working"
                  : row.status === "err"
                    ? "failed"
                    : "idle"
            }
            size={21}
          />
          <span className="shrink-0">
            <HighlightedText text={row.name} query={query} />
          </span>
          {row.summary ? (
            <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
              <HighlightedText text={row.summary} query={query} />
            </span>
          ) : null}
          <span className="ms-auto shrink-0 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Bot</T>
            </span>
            <span className="hidden sm:inline">{botStatusLabel(row.status)}</span>
          </span>
        </>
      );

    case "group":
      return (
        <>
          <UsersIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="shrink-0">
            <HighlightedText text={row.title} query={query} />
          </span>
          {row.goal ? (
            <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
              <HighlightedText text={row.goal} query={query} />
            </span>
          ) : null}
          <span className="ms-auto shrink-0 text-xs text-muted-foreground">
            {gt("Group", { $context: "silan group breadcrumb" })}
          </span>
        </>
      );

    case "new-topic":
      return (
        <>
          <SquarePenIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="min-w-0 truncate font-medium">
            <HighlightedText text={gt("New topic")} query={query} />
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "open-inbox":
      return (
        <>
          <InboxIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="min-w-0 truncate">
            <HighlightedText
              text={gt("Pending", { $context: "silan sidebar header button" })}
              query={query}
            />
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "open-her":
      return (
        <>
          <SilanQuarterGlyph size={16} className={rowIconClass} />
          <span className="min-w-0 truncate">
            <HighlightedText
              text={gt("Memory", { $context: "silan sidebar header button" })}
              query={query}
            />
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "open-notes":
      return (
        <>
          <PierreEntryIcon
            pathValue="note.md"
            kind="file"
            theme={resolvedTheme}
            className="size-4 shrink-0"
          />
          <span className="min-w-0 truncate">
            <HighlightedText text={gt("Notes")} query={query} />
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "send-feedback":
      return (
        <>
          <MessageSquareIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="min-w-0 truncate font-medium">
            <HighlightedText text={gt("Send feedback")} query={query} />
          </span>
          <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
            <T>Report a bug or send a suggestion</T>
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "setting":
      return (
        <>
          <SettingsIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="min-w-0 truncate">
            <T>Settings</T>
            {" · "}
            <HighlightedText text={row.label} query={query} />
          </span>
          <span className="ms-auto shrink-0 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Settings</T>
            </span>
            <span className="hidden sm:inline">
              <T>Open settings</T>
            </span>
          </span>
        </>
      );

    case "move-target-space":
      return (
        <>
          <SilanSpaceSeal space={{ id: row.spaceId, title: row.title }} size="sm" />
          <span className={cn("min-w-0 truncate", isHighlighted && "font-medium")}>
            <HighlightedText text={row.title} query={query} />
          </span>
          {row.goal ? (
            <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
              {row.goal}
            </span>
          ) : null}
          <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {row.isCurrent ? (
              <T>Current space</T>
            ) : isHighlighted ? (
              <>
                <T>Move here</T>
                <kbd data-silan-palette-kbd="" className="hidden sm:inline-flex">
                  ↵
                </kbd>
              </>
            ) : (
              <T>Move</T>
            )}
          </span>
        </>
      );

    case "create-and-move-space":
      return (
        <>
          <PlusIcon className={rowIconClass} strokeWidth={1.5} aria-hidden="true" />
          <span className="min-w-0 truncate font-medium text-primary">
            {row.prefillTitle ? (
              gt('Create new space "{title}" and move this topic…', { title: row.prefillTitle })
            ) : (
              <T>Create new space and move this topic…</T>
            )}
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">⌘N</kbd>
          </span>
        </>
      );
  }
}
