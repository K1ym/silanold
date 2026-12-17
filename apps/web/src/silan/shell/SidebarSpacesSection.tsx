import {
  formatSilanChineseCount,
  type SilanSidebarGroupRow,
  type SilanSidebarProjectChild,
} from "@t3tools/client-runtime/state/silan";
import type { ThreadId } from "@t3tools/contracts";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { ChevronRightIcon, EllipsisIcon, GitForkIcon, PlusIcon } from "lucide-react";

import type {
  ArchivedSpaceRow,
  summarizeQuietSetAsideSpaces,
} from "../../components/settings/archivedItems.logic";
import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { SilanCompanionAvatar, SilanGroupAvatar } from "../silanAvatars";
import { SilanSpaceSeal } from "../spaces";
import {
  resolveSilanTopicDisplayTitle,
  type SilanSidebarLooseTopicRow,
  type SilanSidebarSpaceRow,
} from "../spaces/silanSpaces.logic";
import type { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";
import {
  NoteTreeKindIcon,
  SidebarIconBtnTooltip as IconBtnTooltip,
  SidebarPersonalTopicsSection,
  SidebarPinnedSection,
} from "./SidebarPinnedAndPersonalSections";
import type {
  SilanSidebarPinnedItem,
  SilanSidebarSpaceNotesBucket,
} from "./silanSidebarSections.logic";

const projHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/proj:opacity-100 group-hover/proj:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

function formatSpaceHoverSummary(
  row: SilanSidebarSpaceRow,
  isChinese: boolean,
  gt: ReturnType<typeof useGT>,
): string | null {
  const countStr = (n: number) => (isChinese ? formatSilanChineseCount(n) : String(n));
  const parts: string[] = [];

  if (row.status === "paused") {
    parts.push(gt("Paused", { $context: "silan space status" }));
  }

  if (row.leadBot) {
    parts.push(
      gt("{bot} leads", {
        bot: row.leadBot.name,
        $context: "silan sidebar project hover lead",
      }),
    );
  }

  const urgentTotal = row.waitingCount + row.failedCount;
  if (urgentTotal > 0) {
    parts.push(
      gt("{count, plural, one {# waiting} other {{countText} waiting}}", {
        count: urgentTotal,
        countText: countStr(urgentTotal),
        $context: "silan sidebar project hover waiting count",
      }),
    );
  }

  if (row.workingCount > 0) {
    parts.push(
      gt("{count, plural, one {# working} other {{countText} working}}", {
        count: row.workingCount,
        countText: countStr(row.workingCount),
        $context: "silan sidebar project hover working count",
      }),
    );
  }

  if (parts.length === 0) return null;
  return parts.join(isChinese ? "，" : ", ");
}

export interface SidebarSpacesSectionProps {
  readonly activeWorkThreadId: ThreadId | null;
  readonly onSilanRoute: boolean;
  readonly isNotesRoute: boolean;
  readonly isMobile: boolean;
  readonly isChinese: boolean;
  readonly activeSpaceId: string | null;
  readonly activeConversationId: SilanConversationId | undefined;
  readonly activeNotePageId: SilanWorkObjectId | null;
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly pinnedItems: ReadonlyArray<SilanSidebarPinnedItem>;
  readonly pinnedCollapsed: boolean;
  readonly pinnedTopicIdSet: ReadonlySet<string>;
  readonly visibleSpaceRows: ReadonlyArray<SilanSidebarSpaceRow>;
  /** Spaces are still loading (cold start or reconnect); never show the empty state yet. */
  readonly spacesLoading: boolean;
  readonly spaceGroupsBySpaceId: ReadonlyMap<string, ReadonlyArray<SilanSidebarGroupRow>>;
  readonly spaceNotesBySpaceId: ReadonlyMap<string, SilanSidebarSpaceNotesBucket>;
  readonly groupMetaById: ReadonlyMap<
    string,
    { readonly spaceId: string | null; readonly participantCount: number }
  >;
  readonly toggledSpaceIds: ReadonlySet<string>;
  readonly conversationById: ReadonlyMap<SilanConversationId, SilanConversation>;
  readonly conversationDetails: ReadonlyMap<
    SilanConversationId,
    {
      readonly conversation: SilanConversation | null;
      readonly messages: ReadonlyArray<{ readonly content: string }>;
    }
  >;
  readonly formatForkSidebarTooltip: (conv: SilanConversation) => string | undefined;
  readonly setAsideSummary: ReturnType<typeof summarizeQuietSetAsideSpaces>;
  readonly setAsideExpanded: boolean;
  readonly displayedSetAsideSpaces: ReadonlyArray<ArchivedSpaceRow>;
  readonly collapsedSpaceRestoreKeys: ReadonlySet<string>;
  readonly pendingSpaceRestoreKeys: ReadonlySet<string>;
  readonly canMutateSpace: boolean;
  readonly otherTopics: ReadonlyArray<SilanSidebarLooseTopicRow>;
  readonly shownOtherTopics: ReadonlyArray<SilanSidebarLooseTopicRow>;
  readonly defaultTopicLimit: number;
  readonly otherTopicsCollapsed: boolean;
  readonly showAllOtherTopics: boolean;
  readonly sidebarPinLabel: string;
  readonly sidebarUnpinLabel: string;
  readonly groupBadgeWord: string;
  readonly onTogglePinnedCollapsed: () => void;
  readonly onTogglePinTopic: (conversationId: SilanConversationId) => void;
  readonly onOpenNote: (pageId: SilanWorkObjectId) => void;
  readonly onGoToBot: (botId: SilanBotId) => void;
  readonly onOpenNewSpace: (seedConvId: SilanConversationId | null) => void;
  readonly onToggleSpaceExpand: (spaceId: string) => void;
  readonly onGoToSpace: (spaceId: string, dialog?: "mount" | "edit") => void;
  readonly onGoToGroup: (groupId: SilanSidebarGroupRow["id"]) => void;
  readonly onUpdateSpaceMeta: (
    spaceId: string,
    patch: { readonly pinned?: boolean },
  ) => Promise<unknown>;
  readonly onSetSpaceStatus: (spaceId: string, status: "active" | "paused") => Promise<unknown>;
  readonly onChildJump: (child: SilanSidebarProjectChild) => void;
  readonly onToggleSetAsideExpanded: () => void;
  readonly onRestoreSetAsideSpace: (row: ArchivedSpaceRow) => Promise<void>;
  readonly onToggleOtherTopicsCollapsed: () => void;
  readonly onToggleShowAllOtherTopics: () => void;
  readonly onStartLooseTopic: () => void;
  readonly onOpenTopicConversation: (conversationId: SilanConversationId) => void;
  readonly onAssignConversationToSpace: (
    conversationId: SilanConversationId,
    spaceId: string,
  ) => Promise<unknown>;
}

export function SidebarSpacesSection({
  activeWorkThreadId,
  onSilanRoute,
  isNotesRoute,
  isMobile,
  isChinese,
  activeSpaceId,
  activeConversationId,
  activeNotePageId,
  activeCompanion,
  pinnedItems,
  pinnedCollapsed,
  pinnedTopicIdSet,
  visibleSpaceRows,
  spacesLoading,
  spaceGroupsBySpaceId,
  spaceNotesBySpaceId,
  groupMetaById,
  toggledSpaceIds,
  conversationById,
  conversationDetails,
  formatForkSidebarTooltip,
  setAsideSummary,
  setAsideExpanded,
  displayedSetAsideSpaces,
  collapsedSpaceRestoreKeys,
  pendingSpaceRestoreKeys,
  canMutateSpace,
  otherTopics,
  shownOtherTopics,
  defaultTopicLimit,
  otherTopicsCollapsed,
  showAllOtherTopics,
  sidebarPinLabel,
  sidebarUnpinLabel,
  groupBadgeWord,
  onTogglePinnedCollapsed,
  onTogglePinTopic,
  onOpenNote,
  onGoToBot,
  onOpenNewSpace,
  onToggleSpaceExpand,
  onGoToSpace,
  onGoToGroup,
  onUpdateSpaceMeta,
  onSetSpaceStatus,
  onChildJump,
  onToggleSetAsideExpanded,
  onRestoreSetAsideSpace,
  onToggleOtherTopicsCollapsed,
  onToggleShowAllOtherTopics,
  onStartLooseTopic,
  onOpenTopicConversation,
  onAssignConversationToSpace,
}: SidebarSpacesSectionProps) {
  const gt = useGT();
  const youBadgeLabel = gt("You", {
    $context: "silan project child user badge",
  });
  const untitledNoteLabel = gt("Untitled");

  return (
    <>
      <SidebarPinnedSection
        onSilanRoute={onSilanRoute}
        isNotesRoute={isNotesRoute}
        activeConversationId={activeConversationId}
        activeNotePageId={activeNotePageId}
        activeCompanion={activeCompanion}
        pinnedItems={pinnedItems}
        pinnedCollapsed={pinnedCollapsed}
        conversationDetails={conversationDetails}
        sidebarUnpinLabel={sidebarUnpinLabel}
        onTogglePinnedCollapsed={onTogglePinnedCollapsed}
        onTogglePinTopic={onTogglePinTopic}
        onOpenTopicConversation={onOpenTopicConversation}
        onOpenNote={onOpenNote}
        onGoToBot={onGoToBot}
      />

      <section aria-label={gt("Spaces")} data-silan-sidebar-spaces="">
        <div className="flex h-8 items-center ps-2.5 pe-1 text-2xs leading-3.75 font-medium text-muted-foreground">
          <span>{gt("Spaces")}</span>
          <span className="flex-1" />
          <IconBtnTooltip label={gt("New space")}>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt("New space")}
              onClick={() => onOpenNewSpace(null)}
            >
              <PlusIcon strokeWidth={1.6} />
            </Button>
          </IconBtnTooltip>
        </div>

        {visibleSpaceRows.length === 0 && spacesLoading ? (
          <SidebarLoadingRows label={gt("Loading spaces…")} />
        ) : visibleSpaceRows.length === 0 ? (
          <p
            data-silan-no-spaces=""
            className="px-2.5 py-1 text-xs leading-relaxed text-muted-foreground"
          >
            {gt("No spaces")}{" "}
            <InlineButton onClick={() => onOpenNewSpace(null)}>
              {gt("New space", { $context: "silan sidebar empty space action" })}
            </InlineButton>
          </p>
        ) : (
          visibleSpaceRows.map((space) => {
            const spaceGroups = spaceGroupsBySpaceId.get(space.id) ?? [];
            const spaceNotesBucket = spaceNotesBySpaceId.get(space.id);
            const spaceNotes = spaceNotesBucket?.notes ?? [];
            const overflowNoteCount = spaceNotesBucket?.overflowCount ?? 0;
            const hasChildren =
              spaceGroups.length > 0 || space.activeChildren.length > 0 || spaceNotes.length > 0;
            const hasActiveNoteChild =
              isNotesRoute &&
              activeNotePageId !== null &&
              spaceNotes.some((note) => note.id === activeNotePageId);
            const defaultExpanded = spaceGroups.length > 0 || hasActiveNoteChild;
            const expanded = defaultExpanded
              ? !toggledSpaceIds.has(space.id)
              : toggledSpaceIds.has(space.id);
            const isSelected = activeSpaceId === space.id;
            const hoverSummary = formatSpaceHoverSummary(space, isChinese, gt);

            const spacePrimaryButton = (
              <button
                type="button"
                aria-current={isSelected ? "page" : undefined}
                onClick={() => onGoToSpace(space.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span className="relative inline-block size-5 shrink-0">
                  <SilanSpaceSeal
                    space={space}
                    state={space.ringState}
                    size="sm"
                    dimmed={space.status === "completed" || space.status === "abandoned"}
                  />
                  {space.leadBot ? (
                    <span
                      data-silan-cutout=""
                      className="absolute -end-1 -bottom-1 inline-flex rounded-full"
                    >
                      <SilanCompanionAvatar
                        avatar={space.leadBot.avatar}
                        diameterPx={13}
                        state="idle"
                      />
                    </span>
                  ) : null}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-silan-nav",
                    isSelected ? "font-medium text-foreground" : "text-foreground",
                    (space.status === "completed" || space.status === "abandoned") &&
                      "text-muted-foreground",
                  )}
                >
                  {space.title}
                </span>
                {hoverSummary ? (
                  <span className="hidden max-w-24 truncate text-2xs text-muted-foreground group-hover/proj:inline">
                    {hoverSummary}
                  </span>
                ) : null}
              </button>
            );

            return (
              <div key={space.id} data-silan-space-item={space.id}>
                <div
                  data-silan-row=""
                  data-selected={isSelected ? "" : undefined}
                  className="group/proj relative flex min-h-8 items-center gap-1 ps-1 pe-2 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
                >
                  {hasChildren ? (
                    <button
                      type="button"
                      aria-label={gt("Toggle items in {space}", { space: space.title })}
                      aria-expanded={expanded}
                      onClick={() => onToggleSpaceExpand(space.id)}
                      className="relative grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground after:absolute after:-inset-1 after:content-[''] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                    >
                      <ChevronRightIcon
                        aria-hidden="true"
                        strokeWidth={1.75}
                        className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
                      />
                    </button>
                  ) : (
                    <span aria-hidden="true" className="size-5 shrink-0" />
                  )}

                  {hoverSummary ? (
                    <Tooltip>
                      <TooltipTrigger render={spacePrimaryButton} />
                      <TooltipPopup side="right">{hoverSummary}</TooltipPopup>
                    </Tooltip>
                  ) : (
                    spacePrimaryButton
                  )}

                  <span className={projHoverRevealClass}>
                    <Menu>
                      <IconBtnTooltip label={gt("More actions")}>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-sm"
                              variant="ghost-muted"
                              aria-label={gt("More actions for {name}", {
                                name: space.title,
                              })}
                            />
                          }
                        >
                          <EllipsisIcon strokeWidth={1.5} />
                        </MenuTrigger>
                      </IconBtnTooltip>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => onGoToSpace(space.id)}>
                          {gt("Open space")}
                        </MenuItem>
                        <MenuItem onClick={() => onGoToSpace(space.id, "edit")}>
                          {gt("Rename")}
                        </MenuItem>
                        <MenuItem onClick={() => onGoToSpace(space.id, "mount")}>
                          {gt("Manage mounts…")}
                        </MenuItem>
                        <MenuItem
                          onClick={() =>
                            void onUpdateSpaceMeta(space.id, { pinned: !space.pinned })
                          }
                        >
                          {space.pinned ? sidebarUnpinLabel : sidebarPinLabel}
                        </MenuItem>
                        <MenuSeparator />
                        {space.status === "active" ? (
                          <MenuItem onClick={() => void onSetSpaceStatus(space.id, "paused")}>
                            {gt("Pause space")}
                          </MenuItem>
                        ) : (
                          <MenuItem onClick={() => void onSetSpaceStatus(space.id, "active")}>
                            {gt("Resume space")}
                          </MenuItem>
                        )}
                      </MenuPopup>
                    </Menu>
                  </span>
                </div>

                {expanded && hasChildren ? (
                  <div
                    data-silan-space-children={space.id}
                    className="relative ms-3.5 flex flex-col gap-0.5 border-s border-border/60 ps-2 pb-1"
                  >
                    {spaceGroups.map((spaceGroup) => {
                      const isGroupSelected =
                        activeCompanion?.kind === "group" &&
                        activeCompanion.groupId === spaceGroup.id;
                      const participantCount = groupMetaById.get(spaceGroup.id)?.participantCount;
                      return (
                        <div
                          key={spaceGroup.id}
                          data-silan-row=""
                          data-silan-group-row={spaceGroup.id}
                          data-selected={isGroupSelected ? "" : undefined}
                          className="group/row relative flex h-8 items-center rounded-md px-2 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
                        >
                          <button
                            type="button"
                            aria-current={isGroupSelected ? "page" : undefined}
                            onClick={() => onGoToGroup(spaceGroup.id)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 text-start text-silan-nav outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            <SilanGroupAvatar
                              front={spaceGroup.frontAvatar}
                              back={spaceGroup.backAvatar}
                              state={spaceGroup.ringState}
                            />
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate",
                                isGroupSelected
                                  ? "font-medium text-foreground"
                                  : "text-muted-foreground group-hover/row:text-foreground",
                              )}
                            >
                              {spaceGroup.title}
                            </span>
                            <span className="shrink-0 text-2xs leading-4 text-muted-foreground tabular-nums">
                              {participantCount !== undefined
                                ? `${groupBadgeWord} · ${participantCount}`
                                : groupBadgeWord}
                            </span>
                          </button>
                        </div>
                      );
                    })}

                    {space.activeChildren.map((child) => {
                      const childConv =
                        child.jump.kind === "conversation"
                          ? conversationById.get(child.jump.conversationId)
                          : undefined;
                      const isForkedChild = Boolean(childConv?.forkedFrom);
                      const forkTooltip = childConv
                        ? formatForkSidebarTooltip(childConv)
                        : undefined;
                      const isChildSelected =
                        child.jump.kind === "conversation"
                          ? onSilanRoute && activeConversationId === child.jump.conversationId
                          : child.jump.kind === "bot"
                            ? activeCompanion?.kind === "bot" &&
                              activeCompanion.botId === child.jump.botId
                            : activeWorkThreadId === child.jump.threadId;
                      const rowButton = (
                        <button
                          key={child.key}
                          type="button"
                          data-silan-row=""
                          data-selected={isChildSelected ? "" : undefined}
                          aria-current={isChildSelected ? "page" : undefined}
                          onClick={() => onChildJump(child)}
                          className={cn(
                            "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-start text-silan-nav outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
                            isChildSelected
                              ? "font-medium text-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          {child.actor.kind === "you" ? (
                            <span
                              aria-hidden="true"
                              data-silan-me-badge={child.ringState}
                              className="grid size-4 shrink-0 place-items-center rounded-full text-3xs leading-none text-foreground select-none"
                            >
                              {youBadgeLabel}
                            </span>
                          ) : (
                            <SilanCompanionAvatar
                              avatar={child.actor.avatar}
                              diameterPx={16}
                              state={child.ringState}
                            />
                          )}
                          <span className="min-w-0 flex-1 truncate">
                            {child.jump.kind === "conversation"
                              ? resolveSilanTopicDisplayTitle({
                                  title: child.title,
                                  messages: conversationDetails.get(child.jump.conversationId)
                                    ?.messages,
                                  fallback: gt("New topic"),
                                })
                              : child.title || gt("New topic")}
                          </span>
                          {child.actor.kind === "you" || child.actor.kind === "work" ? (
                            child.actor.runnerLabel ? (
                              <span className="shrink-0 text-2xs text-muted-foreground">
                                {child.actor.runnerLabel}
                              </span>
                            ) : null
                          ) : null}
                          {isForkedChild ? (
                            <GitForkIcon
                              aria-hidden="true"
                              strokeWidth={1.5}
                              data-silan-fork-cue=""
                              className="size-3 shrink-0 text-muted-foreground transition-opacity duration-(--silan-dur-press,120ms) ease-out"
                            />
                          ) : null}
                        </button>
                      );
                      return forkTooltip ? (
                        <Tooltip key={child.key}>
                          <TooltipTrigger delay={400} render={rowButton} />
                          <TooltipPopup side="right">{forkTooltip}</TooltipPopup>
                        </Tooltip>
                      ) : (
                        rowButton
                      );
                    })}

                    {spaceNotes.map((note) => {
                      const isNoteSelected = isNotesRoute && activeNotePageId === note.id;
                      return (
                        <button
                          key={`note:${note.id}`}
                          type="button"
                          data-silan-row=""
                          data-silan-space-note={note.id}
                          data-note-kind={note.kind}
                          data-selected={isNoteSelected ? "" : undefined}
                          aria-current={isNoteSelected ? "page" : undefined}
                          onClick={() => onOpenNote(note.id)}
                          className={cn(
                            "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-start text-silan-nav outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
                            isNoteSelected
                              ? "font-medium text-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          <NoteTreeKindIcon note={note} />
                          <span className="min-w-0 flex-1 truncate">
                            {note.title || untitledNoteLabel}
                          </span>
                        </button>
                      );
                    })}

                    {overflowNoteCount > 0 ? (
                      <button
                        type="button"
                        data-silan-space-notes-more={space.id}
                        onClick={() => onGoToSpace(space.id)}
                        className="flex h-6.5 w-full cursor-pointer items-center rounded-md px-2 text-start text-2xs text-muted-foreground tabular-nums hover:bg-silan-row hover:text-foreground"
                      >
                        {gt("+{count} more notes", { count: overflowNoteCount })}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        )}

        {setAsideSummary.showRow ? (
          <div data-silan-sidebar-set-aside="" className="mt-1 flex flex-col">
            <button
              type="button"
              aria-expanded={setAsideExpanded}
              onClick={onToggleSetAsideExpanded}
              className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 text-silan-nav text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <ChevronRightIcon
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className={cn(
                    "size-3.5 shrink-0 transition-transform",
                    setAsideExpanded && "rotate-90",
                  )}
                />
                <span className="truncate tabular-nums">
                  {setAsideSummary.visibleCount > 0
                    ? gt("Set aside · {count, plural, one {# space} other {# spaces}}", {
                        count: setAsideSummary.visibleCount,
                      })
                    : gt("Set aside")}
                </span>
              </span>
              <span className="shrink-0 text-muted-foreground">
                {setAsideExpanded
                  ? gt("Collapse", { $context: "silan archived disclosure" })
                  : gt("Expand", { $context: "silan archived disclosure" })}
              </span>
            </button>

            <div
              className="silan-collapse-row"
              data-collapsed={!setAsideExpanded ? "true" : undefined}
            >
              <div inert={!setAsideExpanded} className="flex flex-col ps-3 pt-0.5">
                {displayedSetAsideSpaces.map((row) => {
                  const isCollapsed = collapsedSpaceRestoreKeys.has(row.key);
                  return (
                    <div
                      key={row.key}
                      className="silan-collapse-row"
                      data-collapsed={isCollapsed ? "true" : undefined}
                    >
                      <div className="flex h-8 items-center justify-between gap-2 rounded-md px-2 text-silan-nav text-muted-foreground hover:bg-silan-row">
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <SilanSpaceSeal space={row.space} size="sm" dimmed />
                          <span className="truncate">{row.space.title}</span>
                        </span>
                        <Button
                          type="button"
                          variant="primary-text"
                          size="xs"
                          disabled={
                            !canMutateSpace || pendingSpaceRestoreKeys.has(row.key) || isCollapsed
                          }
                          aria-label={gt("Restore {title}", { title: row.space.title })}
                          onClick={() => void onRestoreSetAsideSpace(row)}
                        >
                          {gt("Restore")}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </section>

      <SidebarPersonalTopicsSection
        isMobile={isMobile}
        onSilanRoute={onSilanRoute}
        activeConversationId={activeConversationId}
        pinnedTopicIdSet={pinnedTopicIdSet}
        visibleSpaceRows={visibleSpaceRows}
        conversationById={conversationById}
        conversationDetails={conversationDetails}
        formatForkSidebarTooltip={formatForkSidebarTooltip}
        otherTopics={otherTopics}
        shownOtherTopics={shownOtherTopics}
        defaultTopicLimit={defaultTopicLimit}
        otherTopicsCollapsed={otherTopicsCollapsed}
        showAllOtherTopics={showAllOtherTopics}
        sidebarPinLabel={sidebarPinLabel}
        sidebarUnpinLabel={sidebarUnpinLabel}
        onToggleOtherTopicsCollapsed={onToggleOtherTopicsCollapsed}
        onToggleShowAllOtherTopics={onToggleShowAllOtherTopics}
        onStartLooseTopic={onStartLooseTopic}
        onOpenTopicConversation={onOpenTopicConversation}
        onTogglePinTopic={onTogglePinTopic}
        onAssignConversationToSpace={onAssignConversationToSpace}
        onOpenNewSpace={onOpenNewSpace}
      />
    </>
  );
}

/** Static neutral placeholder bars: no shimmer or pulse (DESIGN.md §6). */
function SidebarLoadingRows({ label }: { readonly label: string }) {
  return (
    <div data-silan-sidebar-loading="" role="status" aria-label={label} className="flex flex-col">
      {[0.72, 0.56, 0.64].map((width) => (
        <div key={width} aria-hidden="true" className="flex h-8 items-center gap-2 px-2.5">
          <span className="size-4 shrink-0 rounded-sm bg-silan-row" />
          <span className="h-2.5 rounded-sm bg-silan-row" style={{ width: `${width * 100}%` }} />
        </div>
      ))}
    </div>
  );
}
