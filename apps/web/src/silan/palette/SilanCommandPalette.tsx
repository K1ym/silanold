import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { applySilanMutation } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversation, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { decodeMsg, T, useGT, useLocale, useMessages } from "gt-react";
import { ArrowRightIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import type { CommandPaletteOpenIntent } from "../../components/CommandPalette.logic";
import {
  SETTINGS_SECTION_LABELS,
  settingsForThisPlatform,
} from "../../components/settings/settingsSearch";
import { useAvailableSettingsSearchItems } from "../../components/settings/useAvailableSettingsSearchItems";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { silanTopicPanelRef, useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSilanBotWorkspace } from "../bots/botOperations";
import { openFeedbackDialog } from "../feedback/feedbackDialogStore";
import { resolveMemoryEntrySpaceId } from "../her/silanHer.logic";
import { silanMemoryEntriesQueryAtom } from "../her/silanHerQueries";
import { parseActiveSilanSpaceId } from "../shell/silanCompanionNavigation";
import {
  focusSilanComposer,
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanShellEnvironmentState,
} from "../shell/silanShellState";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  buildSilanPaletteMoveGroups,
  buildSilanPaletteSearchGroups,
  cycleSilanPaletteScope,
  SILAN_PALETTE_SCOPES,
  type SilanPaletteGroup,
  type SilanPaletteRow,
  type SilanPaletteScope,
  type SilanPaletteSettingsCandidate,
} from "./silanPalette.logic";
import { mutateSilanSpaceCommand, setSilanConversationSpaceCommand } from "./silanPaletteCommands";
import { SilanPaletteFooter, SilanPaletteResultsList } from "./SilanPaletteSearchGroups";
import { useSilanPaletteRemoteSearch } from "./useSilanPaletteRemoteSearch";
import "./silanPalette.css";
import { openSilanNote } from "../shell/silanNavigation";
import { silanEnvironmentSearch, silanHomeSearch } from "../shell/silanSearch";

type PaletteSubmode = "search" | "move" | "create-space" | "create-and-move";

const noPermissionAtom = Atom.make(false);
const emptySilanConversationsStateAtom = Atom.make<{
  readonly conversations: ReadonlyArray<SilanConversation>;
}>({
  conversations: [],
});

export function SilanCommandPaletteDialog(props: {
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const navigate = useNavigate();
  const location = useLocation();
  const registry = useContext(RegistryContext);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const shell = useSilanShellEnvironmentState();
  const environmentId: EnvironmentId | null = shell.environmentId;
  const activeConversationId = shell.activeConversationId;
  const explicitEnvParam = shell.explicitEnvironmentId;

  const [submode, setSubmode] = useState<PaletteSubmode>("search");
  const [scope, setScope] = useState<SilanPaletteScope>("all");
  const [query, setQuery] = useState(() =>
    props.openIntent?.kind === "search" ? props.openIntent.query : "",
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const canMutateSpace = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : mutateSilanSpaceCommand.permissionAtom(environmentId),
  );
  const canSetConversationSpace = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : setSilanConversationSpaceCommand.permissionAtom(environmentId),
  );
  const canViewWork = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : (silan.workCapability?.(environmentId) ?? noPermissionAtom),
  );
  const canViewInbox = canViewWork;
  const canViewMemory = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.memoryCapability(environmentId),
  );
  const notesSupported = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.notesCapability(environmentId),
  );

  const mutateSpace = useAtomCommand(mutateSilanSpaceCommand, { reportFailure: false });
  const setConversationSpace = useAtomCommand(setSilanConversationSpaceCommand, {
    reportFailure: false,
  });

  // Subscribe to conversations list while open so fresh environments populate topics.
  useEnvironmentQuery(environmentId === null ? null : silan.listAtom(environmentId));

  const silanState = useAtomValue(
    environmentId === null ? emptySilanConversationsStateAtom : silan.stateAtom(environmentId),
  );
  const conversations = silanState.conversations;

  const { spaces, refresh: refreshSpaces } = useSilanSpaces(environmentId);

  const notesQuery = useEnvironmentQuery(
    environmentId !== null && notesSupported
      ? silan.notes.list({
          environmentId,
          input: { lifecycle: "active", limit: 200 },
        })
      : null,
  );
  const notes = notesQuery.data?.pages ?? [];

  const botWorkspace = useSilanBotWorkspace(environmentId);
  const bots = botWorkspace.roster?.bots ?? [];
  const botGroups = botWorkspace.roster?.groups ?? [];

  const candidateMemoriesQuery = useEnvironmentQuery(
    environmentId !== null && canViewMemory
      ? silanMemoryEntriesQueryAtom({
          environmentId,
          input: {
            environmentId,
            filterKey: "palette:candidates",
            params: { statuses: ["candidate"], limit: 100 },
          },
        })
      : null,
  );

  const activeMemoriesQuery = useEnvironmentQuery(
    environmentId !== null && canViewMemory
      ? silanMemoryEntriesQueryAtom({
          environmentId,
          input: {
            environmentId,
            filterKey: "palette:active-memories",
            params: { statuses: ["active"], limit: 100 },
          },
        })
      : null,
  );

  const localMemories = [
    ...(activeMemoriesQuery.data?.entries ?? []),
    ...(candidateMemoriesQuery.data?.entries ?? []),
  ];

  const remoteSearch = useSilanPaletteRemoteSearch({
    environmentId,
    active: submode === "search",
    scope,
    query,
    notesSupported,
    canViewMemory,
  });

  const waitingBySpaceId = (() => {
    const counts = new Map<SilanSpaceId, number>();
    for (const work of shell.works) {
      if (work.spaceId && work.status === "proposed") {
        counts.set(work.spaceId, (counts.get(work.spaceId) ?? 0) + 1);
      }
    }
    for (const entry of candidateMemoriesQuery.data?.entries ?? []) {
      const sid = resolveMemoryEntrySpaceId(entry);
      if (sid && entry.status === "candidate") {
        counts.set(sid, (counts.get(sid) ?? 0) + 1);
      }
    }
    return counts;
  })();

  const availableSettingsSearchItems = useAvailableSettingsSearchItems();
  const settingsCandidates: ReadonlyArray<SilanPaletteSettingsCandidate> = settingsForThisPlatform(
    availableSettingsSearchItems,
  ).map((item) => ({
    id: item.id,
    to: item.to,
    ...(item.targetId ? { targetId: item.targetId } : {}),
    sectionTitle: messages(SETTINGS_SECTION_LABELS[item.to]),
    itemTitle: messages(item.title),
    searchTerms: [
      item.title,
      SETTINGS_SECTION_LABELS[item.to],
      ...(item.searchTerms ?? []),
    ].flatMap((term) => [messages(term), decodeMsg(term)]),
  }));

  const activeConversation =
    activeConversationId === undefined
      ? null
      : (conversations.find((conv) => conv.id === activeConversationId) ?? null);

  const hasMovableConversation = Boolean(activeConversation && canSetConversationSpace);

  const groups: ReadonlyArray<SilanPaletteGroup> = (() => {
    if (submode === "move") {
      return buildSilanPaletteMoveGroups({
        rawQuery: query,
        spaces,
        currentSpaceId: activeConversation?.spaceId ?? null,
      });
    }
    if (submode === "create-space" || submode === "create-and-move") {
      return [];
    }
    return buildSilanPaletteSearchGroups({
      scope,
      rawQuery: query,
      canMutateSpace,
      hasMovableConversation,
      hasEnvironment: environmentId !== null,
      canViewInbox,
      canViewMemory,
      canViewNotes: notesSupported,
      spaces,
      conversations,
      notes,
      ftsNotes: remoteSearch.ftsNotes,
      searchedMemories: remoteSearch.searchedMemories,
      workspaceMemories: remoteSearch.workspaceMemories,
      workspaceMessages: remoteSearch.workspaceMessages,
      workspaceSpaces: remoteSearch.workspaceSpaces,
      memories: localMemories,
      bots,
      botGroups,
      settings: settingsCandidates,
      waitingBySpaceId,
    });
  })();

  const flatRows: ReadonlyArray<SilanPaletteRow> = groups.flatMap((group) => group.rows);
  const clampedActiveIndex =
    flatRows.length === 0 ? -1 : Math.min(activeIndex, flatRows.length - 1);

  const scopeLabel = (item: SilanPaletteScope): string => {
    switch (item) {
      case "all":
        return gt("All", { $context: "silan command palette scope chip" });
      case "spaces":
        return gt("Spaces", { $context: "silan command palette scope chip" });
      case "topics":
        return gt("Topics", { $context: "silan command palette scope chip" });
      case "notes":
        return gt("Notes", { $context: "silan command palette scope chip" });
      case "memories":
        return gt("Memories", { $context: "silan command palette scope chip" });
      case "bots":
        return gt("Bots", { $context: "silan command palette scope chip" });
      case "settings":
        return gt("Settings", { $context: "silan command palette scope chip" });
    }
  };

  const groupHeading = (groupId: SilanPaletteGroup["id"]): string => {
    switch (groupId) {
      case "quick-actions":
        return gt("Actions");
      case "space-actions":
        return gt("Space actions");
      case "bot-actions":
        return gt("Actions");
      case "bot-templates":
        return gt("Create from template");
      case "spaces":
        return gt("Spaces");
      case "topics-notes":
        return gt("Topics & notes");
      case "messages":
        return gt("Past messages", { $context: "silan command palette group heading" });
      case "memories":
        return gt("Memories");
      case "bots-settings":
        return gt("Bots & settings");
      case "existing-spaces":
        return gt("Existing spaces");
      case "create-new":
        return gt("Or create new");
    }
  };

  const botStatusLabel = (status: "idle" | "work" | "wait" | "err"): string => {
    switch (status) {
      case "wait":
        return gt("Needs approval", { $context: "silan palette bot status" });
      case "work":
        return gt("Working", { $context: "silan palette bot status" });
      case "err":
        return gt("Failed", { $context: "silan palette bot status" });
      case "idle":
        return gt("Idle", { $context: "silan palette bot status" });
    }
  };

  const focusInput = () => {
    inputRef.current?.focus();
  };

  const handleCreateSpace = async (rawTitle: string, bindCurrentConversation: boolean) => {
    const trimmed = rawTitle.trim();
    if (!trimmed || !environmentId || isSubmitting) return;
    setIsSubmitting(true);
    const targetConversation = bindCurrentConversation ? activeConversation : null;
    const res = await mutateSpace({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        ...(targetConversation ? { conversationId: targetConversation.id } : {}),
        change: {
          action: "create",
          title: trimmed,
          goal: trimmed,
          origin: "userStated",
          ...(targetConversation ? { bindOriginConversation: true } : {}),
        },
      },
    });
    setIsSubmitting(false);
    if (AsyncResult.isSuccess(res)) {
      if (res.value.boundConversation) {
        const stateAtom = silan.stateAtom(environmentId);
        registry.set(
          stateAtom,
          applySilanMutation(registry.get(stateAtom), {
            conversation: res.value.boundConversation,
          }),
        );
      }
      refreshSpaces();
      props.setOpen(false);
      toastManager.add({
        type: "success",
        title: bindCurrentConversation
          ? gt('Created space "{space}" and moved topic', { space: res.value.space.title })
          : gt('Created space "{space}"', { space: res.value.space.title }),
      });
      if (!bindCurrentConversation) {
        setSilanActivePanel(null);
        await navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: res.value.space.id },
          search: silanEnvironmentSearch(explicitEnvParam),
        });
      }
    } else {
      toastManager.add({
        type: "error",
        title: gt("Could not create space. Please try again."),
      });
    }
  };

  const handleMoveConversationToSpace = async (spaceId: SilanSpaceId, spaceTitle: string) => {
    if (!environmentId || !activeConversation || isSubmitting) return;
    if (activeConversation.spaceId === spaceId) {
      props.setOpen(false);
      return;
    }
    setIsSubmitting(true);
    const res = await setConversationSpace({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId: activeConversation.id,
        expectedRevision: activeConversation.revision,
        spaceId,
      },
    });
    setIsSubmitting(false);
    if (AsyncResult.isSuccess(res)) {
      const stateAtom = silan.stateAtom(environmentId);
      registry.set(
        stateAtom,
        applySilanMutation(registry.get(stateAtom), {
          conversation: res.value.conversation,
        }),
      );
      refreshSpaces();
      props.setOpen(false);
      toastManager.add({
        type: "success",
        title: gt('Moved topic to "{space}"', { space: spaceTitle }),
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt("Could not move topic to space. Please try again."),
      });
    }
  };

  const executeRow = async (row: SilanPaletteRow, openInRightPanel: boolean) => {
    switch (row.kind) {
      case "create-space": {
        if (row.prefillTitle) {
          await handleCreateSpace(row.prefillTitle, false);
        } else {
          setSubmode("create-space");
          setQuery("");
          setActiveIndex(0);
          focusInput();
        }
        return;
      }
      case "enter-move-space": {
        if (row.disabled) return;
        setSubmode("move");
        setQuery("");
        setActiveIndex(0);
        focusInput();
        return;
      }
      case "space": {
        if (!environmentId) return;
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: row.spaceId },
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "topic":
      case "message": {
        if (!environmentId) return;
        rememberSilanRouteSelection({
          explicitEnvironmentId: explicitEnvParam,
          resolvedEnvironmentId: environmentId,
          conversationId: row.conversationId,
        });
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/",
          search: silanHomeSearch({
            explicitEnvironmentId: explicitEnvParam,
            conversationId: row.conversationId,
            ...(row.kind === "message" ? { focusMessageId: row.messageId } : {}),
          }),
        });
        return;
      }
      case "note": {
        if (!environmentId) return;
        const isNarrowViewport =
          typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches;
        if (openInRightPanel || isNarrowViewport) {
          const panelRef = silanTopicPanelRef(environmentId, activeConversationId ?? null);
          useRightPanelStore.getState().openSilanNote(panelRef, {
            pageId: row.noteId,
            ...(row.title ? { title: row.title } : {}),
          });
          props.setOpen(false);
          if (location.pathname !== "/" && location.pathname !== "/silan") {
            await navigate({
              to: "/",
              search: silanHomeSearch({
                explicitEnvironmentId: explicitEnvParam,
                conversationId: activeConversationId,
              }),
            });
          }
          return;
        }
        useRightPanelStore.getState().updateSilanNotesPanel(environmentId, { reference: null });
        props.setOpen(false);
        await openSilanNote(navigate, {
          environmentId,
          explicitEnvironmentId: explicitEnvParam,
          pageId: row.noteId,
          ...(row.blockId === undefined ? {} : { blockId: row.blockId }),
        });
        return;
      }
      case "memory": {
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/her",
          search: {
            ...silanEnvironmentSearch(explicitEnvParam),
            focus: `memory:${row.memoryId}`,
          },
        });
        return;
      }
      case "create-bot": {
        const currentSpaceId = parseActiveSilanSpaceId(location.pathname);
        props.setOpen(false);
        await navigate({
          to: "/bots",
          search: {
            ...silanEnvironmentSearch(explicitEnvParam),
            flow: "create",
            ...(currentSpaceId ? { spaceId: currentSpaceId } : {}),
          },
        });
        return;
      }
      case "draft-bot": {
        const currentSpaceId = parseActiveSilanSpaceId(location.pathname);
        props.setOpen(false);
        await navigate({
          to: "/bots",
          search: {
            ...silanEnvironmentSearch(explicitEnvParam),
            flow: "draft",
            ...(currentSpaceId ? { spaceId: currentSpaceId } : {}),
          },
        });
        return;
      }
      case "bot-template": {
        const currentSpaceId = parseActiveSilanSpaceId(location.pathname);
        props.setOpen(false);
        await navigate({
          to: "/bots",
          search: {
            ...silanEnvironmentSearch(explicitEnvParam),
            flow: "create",
            templateId: row.templateId,
            ...(currentSpaceId ? { spaceId: currentSpaceId } : {}),
          },
        });
        return;
      }
      case "bot": {
        props.setOpen(false);
        await navigate({
          to: "/bots/$botId",
          params: { botId: row.botId },
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "group": {
        props.setOpen(false);
        await navigate({
          to: "/groups/$groupId",
          params: { groupId: row.groupId },
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "new-topic": {
        setSilanActivePanel(null);
        rememberSilanRouteSelection({
          explicitEnvironmentId: explicitEnvParam,
          resolvedEnvironmentId: environmentId,
          conversationId: undefined,
        });
        props.setOpen(false);
        await navigate({
          to: "/",
          search: silanHomeSearch({ explicitEnvironmentId: explicitEnvParam }),
        });
        if (typeof requestAnimationFrame === "function") {
          focusSilanComposer();
        }
        return;
      }
      case "open-inbox": {
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/inbox",
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "open-her": {
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/her",
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "open-notes": {
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/notes",
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "setting": {
        props.setOpen(false);
        await navigate({
          to: row.to,
          ...(explicitEnvParam ? { search: { machine: explicitEnvParam } } : {}),
          ...(row.targetId ? { hash: row.targetId, hashScrollIntoView: false } : {}),
          replace: location.pathname === row.to,
        });
        return;
      }
      case "send-feedback": {
        props.setOpen(false);
        openFeedbackDialog({ source: "palette", triggerElement: null });
        return;
      }
      case "move-target-space": {
        await handleMoveConversationToSpace(row.spaceId, row.title);
        return;
      }
      case "create-and-move-space": {
        if (row.prefillTitle) {
          await handleCreateSpace(row.prefillTitle, true);
        } else {
          setSubmode("create-and-move");
          setQuery("");
          setActiveIndex(0);
          focusInput();
        }
        return;
      }
    }
  };

  const handleBackToSearch = () => {
    setSubmode("search");
    setQuery("");
    setActiveIndex(0);
    focusInput();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Escape submode return with parent CommandDialog while mounted
  useEffect(() => {
    const ref = props.escapeHandlerRef;
    if (!ref) return;
    ref.current = () => {
      if (submode === "search") return false;
      setSubmode("search");
      setQuery("");
      setActiveIndex(0);
      inputRef.current?.focus();
      return true;
    };
    return () => {
      ref.current = null;
    };
  }, [props.escapeHandlerRef, submode]);

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === "Escape" && submode !== "search") {
      event.preventDefault();
      event.stopPropagation();
      handleBackToSearch();
      return;
    }

    if (event.key === "Tab" && submode === "search") {
      event.preventDefault();
      setScope((current) => cycleSilanPaletteScope(current, event.shiftKey));
      setActiveIndex(0);
      return;
    }

    if (event.key === "Backspace" && query.length === 0 && submode !== "search") {
      event.preventDefault();
      handleBackToSearch();
      return;
    }

    if (submode === "move" && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") {
      event.preventDefault();
      if (query.trim()) {
        void handleCreateSpace(query.trim(), true);
      } else {
        setSubmode("create-and-move");
        setActiveIndex(0);
      }
      return;
    }

    if (submode === "create-space" || submode === "create-and-move") {
      if (event.key === "Enter" && query.trim()) {
        event.preventDefault();
        void handleCreateSpace(query.trim(), submode === "create-and-move");
      }
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flatRows.length > 0) {
        setActiveIndex((prev) => (Math.min(prev, flatRows.length - 1) + 1) % flatRows.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flatRows.length > 0) {
        setActiveIndex(
          (prev) => (Math.min(prev, flatRows.length - 1) - 1 + flatRows.length) % flatRows.length,
        );
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const targetRow = clampedActiveIndex >= 0 ? flatRows[clampedActiveIndex] : undefined;
      if (targetRow) {
        void executeRow(targetRow, event.metaKey || event.ctrlKey);
      }
    }
  };

  const inputPlaceholder = (() => {
    if (submode === "move") {
      return gt("Choose or create a space…");
    }
    if (submode === "create-space" || submode === "create-and-move") {
      return gt("Space name");
    }
    return gt("Search…");
  })();

  return (
    <div data-silan-palette="" data-submode={submode} className="flex min-h-0 flex-col">
      {/* Top Query Bar */}
      <div className="flex h-11.5 items-center gap-2 border-b border-border px-3 sm:h-13 sm:gap-2.5 sm:px-4">
        {submode === "search" ? (
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : submode === "move" ? (
          <span data-silan-palette-act-badge="">
            <ArrowRightIcon className="size-3.5" aria-hidden="true" />
            <T>Move to space</T>
          </span>
        ) : (
          <span data-silan-palette-act-badge="">
            <PlusIcon className="size-3.5" aria-hidden="true" />
            {submode === "create-and-move" ? <T>New space & move</T> : <T>New space</T>}
          </span>
        )}
        <input
          ref={inputRef}
          autoFocus
          type="text"
          value={query}
          disabled={isSubmitting}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleInputKeyDown}
          placeholder={inputPlaceholder}
          aria-label={inputPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none sm:text-base"
        />
        <kbd data-silan-palette-kbd="" data-silan-palette-esc="">
          Esc
        </kbd>
        <button
          type="button"
          onClick={() => props.setOpen(false)}
          className="inline-flex cursor-pointer items-center text-xs font-medium text-primary sm:hidden"
        >
          <T>Cancel</T>
        </button>
      </div>

      {/* Scope Filter Chips (Search Mode Only) */}
      {submode === "search" ? (
        <div
          data-silan-palette-filters=""
          data-h-scroll-fade=""
          role="tablist"
          aria-label={gt("Search scope")}
          className="flex items-center gap-1.25 overflow-x-auto px-2.5 py-1.75 sm:px-3.5 sm:py-2"
        >
          {SILAN_PALETTE_SCOPES.map((item) => {
            const isActive = scope === item;
            return (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-silan-palette-chip=""
                data-active={isActive ? "" : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setScope(item);
                  setActiveIndex(0);
                  focusInput();
                }}
              >
                {scopeLabel(item)}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Inline Create Space Prompt Body */}
      {submode === "create-space" || submode === "create-and-move" ? (
        <div className="flex flex-col gap-2 px-3 py-3 sm:px-4">
          <button
            type="button"
            disabled={!query.trim() || isSubmitting}
            onClick={() => void handleCreateSpace(query, submode === "create-and-move")}
            data-silan-palette-row=""
            data-highlighted=""
            className="disabled:opacity-50"
          >
            <PlusIcon
              className="size-4 shrink-0 text-primary"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className="min-w-0 truncate font-medium">
              {query.trim() ? (
                submode === "create-and-move" ? (
                  gt('Create space "{title}" and move current topic', { title: query.trim() })
                ) : (
                  gt('Create space "{title}"', { title: query.trim() })
                )
              ) : (
                <T>Space name</T>
              )}
            </span>
            <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
              <kbd data-silan-palette-kbd="">↵</kbd>
            </span>
          </button>
        </div>
      ) : (
        /* Results List with Shared GlideMenu */
        <SilanPaletteResultsList
          groups={groups}
          query={query}
          clampedActiveIndex={clampedActiveIndex}
          isChineseLocale={locale.toLowerCase().startsWith("zh")}
          groupHeading={groupHeading}
          botStatusLabel={botStatusLabel}
          onHoverIndex={setActiveIndex}
          onExecuteRow={(row, openInRightPanel) => void executeRow(row, openInRightPanel)}
        />
      )}

      {/* Desktop Footer */}
      <SilanPaletteFooter submode={submode} onBackToSearch={handleBackToSearch} />
    </div>
  );
}
