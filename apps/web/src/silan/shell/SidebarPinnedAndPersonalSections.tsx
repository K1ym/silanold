import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import {
  ChevronRightIcon,
  EllipsisIcon,
  FileTextIcon,
  GitForkIcon,
  MessageSquareIcon,
  PinOffIcon,
  PlusIcon,
  Table2Icon,
} from "lucide-react";
import type { ReactElement } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { SilanCompanionAvatar } from "../silanAvatars";
import {
  resolveSilanTopicDisplayTitle,
  type SilanSidebarLooseTopicRow,
  type SilanSidebarSpaceRow,
} from "../spaces/silanSpaces.logic";
import type { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";
import type { SilanSidebarNoteRow, SilanSidebarPinnedItem } from "./silanSidebarSections.logic";

const sidebarRowHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

export function SidebarIconBtnTooltip({
  label,
  side = "top",
  children,
}: {
  readonly label: string;
  readonly side?: "top" | "right" | "bottom";
  readonly children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side={side}>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function NoteTreeKindIcon({ note }: { readonly note: SilanSidebarNoteRow }) {
  if (note.icon) {
    return (
      <span
        aria-hidden="true"
        data-silan-note-icon="custom"
        className="grid size-4 shrink-0 place-items-center text-xs leading-none select-none"
      >
        {note.icon}
      </span>
    );
  }
  if (note.kind === "database") {
    return (
      <span
        aria-hidden="true"
        data-silan-note-icon="database"
        className="grid size-4 shrink-0 place-items-center rounded-sm bg-silan-ok/14 text-silan-ok-foreground"
      >
        <Table2Icon className="size-3" strokeWidth={1.75} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      data-silan-note-icon="document"
      className="grid size-4 shrink-0 place-items-center rounded-sm bg-silan-accent-surface text-primary"
    >
      <FileTextIcon className="size-3" strokeWidth={1.75} />
    </span>
  );
}

export function SidebarPinnedSection({
  onSilanRoute,
  isNotesRoute,
  activeConversationId,
  activeNotePageId,
  activeCompanion,
  pinnedItems,
  pinnedCollapsed,
  conversationDetails,
  sidebarUnpinLabel,
  onTogglePinnedCollapsed,
  onTogglePinTopic,
  onOpenTopicConversation,
  onOpenNote,
  onGoToBot,
}: {
  readonly onSilanRoute: boolean;
  readonly isNotesRoute: boolean;
  readonly activeConversationId: SilanConversationId | undefined;
  readonly activeNotePageId: SilanWorkObjectId | null;
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly pinnedItems: ReadonlyArray<SilanSidebarPinnedItem>;
  readonly pinnedCollapsed: boolean;
  readonly conversationDetails: ReadonlyMap<
    SilanConversationId,
    {
      readonly conversation: SilanConversation | null;
      readonly messages: ReadonlyArray<{ readonly content: string }>;
    }
  >;
  readonly sidebarUnpinLabel: string;
  readonly onTogglePinnedCollapsed: () => void;
  readonly onTogglePinTopic: (conversationId: SilanConversationId) => void;
  readonly onOpenTopicConversation: (conversationId: SilanConversationId) => void;
  readonly onOpenNote: (pageId: SilanWorkObjectId) => void;
  readonly onGoToBot: (botId: SilanBotId) => void;
}) {
  const gt = useGT();
  if (pinnedItems.length === 0) return null;

  const pinnedSectionLabel = gt("Pinned");
  const untitledNoteLabel = gt("Untitled");

  return (
    <section aria-label={pinnedSectionLabel} data-silan-sidebar-pinned="" className="mb-2">
      <div className="flex h-6 items-center ps-2.5 pe-1 py-0.5 text-2xs leading-3.75 font-medium text-muted-foreground">
        <button
          type="button"
          aria-expanded={!pinnedCollapsed}
          onClick={onTogglePinnedCollapsed}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <ChevronRightIcon
            aria-hidden="true"
            strokeWidth={1.6}
            className={cn("size-3 shrink-0 transition-transform", !pinnedCollapsed && "rotate-90")}
          />
          <span className="truncate">{pinnedSectionLabel}</span>
        </button>
      </div>
      {!pinnedCollapsed ? (
        <div className="flex flex-col gap-0.5">
          {pinnedItems.map((item) => {
            if (item.kind === "topic") {
              const isSelected = onSilanRoute && activeConversationId === item.conversationId;
              const title = resolveSilanTopicDisplayTitle({
                title: item.title,
                messages: conversationDetails.get(item.conversationId)?.messages,
                fallback: gt("New topic"),
              });
              return (
                <div
                  key={item.key}
                  data-silan-row=""
                  data-silan-pinned-item={item.key}
                  data-selected={isSelected ? "" : undefined}
                  className="group/row relative flex min-h-7.5 items-center gap-1 px-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
                >
                  <button
                    type="button"
                    aria-current={isSelected ? "page" : undefined}
                    onClick={() => onOpenTopicConversation(item.conversationId)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {item.busy ? (
                      <span
                        data-silan-spin-ring=""
                        aria-hidden="true"
                        className="size-3.5 shrink-0"
                      />
                    ) : (
                      <MessageSquareIcon
                        aria-hidden="true"
                        strokeWidth={1.6}
                        className="size-3.75 shrink-0 text-muted-foreground/80"
                      />
                    )}
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-xs leading-5",
                        isSelected
                          ? "font-medium text-foreground"
                          : "text-muted-foreground group-hover/row:text-foreground",
                      )}
                    >
                      {title}
                    </span>
                  </button>
                  <span className={sidebarRowHoverRevealClass}>
                    <SidebarIconBtnTooltip label={sidebarUnpinLabel}>
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={sidebarUnpinLabel}
                        onClick={() => onTogglePinTopic(item.conversationId)}
                      >
                        <PinOffIcon strokeWidth={1.5} />
                      </Button>
                    </SidebarIconBtnTooltip>
                  </span>
                </div>
              );
            }

            if (item.kind === "note") {
              const isSelected = isNotesRoute && activeNotePageId === item.note.id;
              return (
                <button
                  key={item.key}
                  type="button"
                  data-silan-row=""
                  data-silan-pinned-item={item.key}
                  data-note-kind={item.note.kind}
                  data-selected={isSelected ? "" : undefined}
                  aria-current={isSelected ? "page" : undefined}
                  onClick={() => onOpenNote(item.note.id)}
                  className={cn(
                    "group/row relative flex min-h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1 text-start text-xs leading-5 outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
                    isSelected ? "font-medium text-foreground" : "text-muted-foreground",
                  )}
                >
                  <NoteTreeKindIcon note={item.note} />
                  <span className="min-w-0 flex-1 truncate">
                    {item.note.title || untitledNoteLabel}
                  </span>
                </button>
              );
            }

            const isSelected =
              activeCompanion?.kind === "bot" && activeCompanion.botId === item.bot.id;
            return (
              <button
                key={item.key}
                type="button"
                data-silan-row=""
                data-silan-pinned-item={item.key}
                data-selected={isSelected ? "" : undefined}
                aria-current={isSelected ? "page" : undefined}
                onClick={() => onGoToBot(item.bot.id)}
                className={cn(
                  "group/row relative flex min-h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1 text-start text-xs leading-5 outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
                  isSelected ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                <SilanCompanionAvatar
                  avatar={item.bot.avatar}
                  diameterPx={18}
                  state={item.bot.ringState}
                />
                <span className="min-w-0 flex-1 truncate">{item.bot.name}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

export function SidebarPersonalTopicsSection({
  isMobile,
  onSilanRoute,
  activeConversationId,
  pinnedTopicIdSet,
  visibleSpaceRows,
  conversationById,
  conversationDetails,
  formatForkSidebarTooltip,
  otherTopics,
  shownOtherTopics,
  defaultTopicLimit,
  otherTopicsCollapsed,
  showAllOtherTopics,
  sidebarPinLabel,
  sidebarUnpinLabel,
  onToggleOtherTopicsCollapsed,
  onToggleShowAllOtherTopics,
  onStartLooseTopic,
  onOpenTopicConversation,
  onTogglePinTopic,
  onAssignConversationToSpace,
  onOpenNewSpace,
}: {
  readonly isMobile: boolean;
  readonly onSilanRoute: boolean;
  readonly activeConversationId: SilanConversationId | undefined;
  readonly pinnedTopicIdSet: ReadonlySet<string>;
  readonly visibleSpaceRows: ReadonlyArray<SilanSidebarSpaceRow>;
  readonly conversationById: ReadonlyMap<SilanConversationId, SilanConversation>;
  readonly conversationDetails: ReadonlyMap<
    SilanConversationId,
    {
      readonly conversation: SilanConversation | null;
      readonly messages: ReadonlyArray<{ readonly content: string }>;
    }
  >;
  readonly formatForkSidebarTooltip: (conv: SilanConversation) => string | undefined;
  readonly otherTopics: ReadonlyArray<SilanSidebarLooseTopicRow>;
  readonly shownOtherTopics: ReadonlyArray<SilanSidebarLooseTopicRow>;
  readonly defaultTopicLimit: number;
  readonly otherTopicsCollapsed: boolean;
  readonly showAllOtherTopics: boolean;
  readonly sidebarPinLabel: string;
  readonly sidebarUnpinLabel: string;
  readonly onToggleOtherTopicsCollapsed: () => void;
  readonly onToggleShowAllOtherTopics: () => void;
  readonly onStartLooseTopic: () => void;
  readonly onOpenTopicConversation: (conversationId: SilanConversationId) => void;
  readonly onTogglePinTopic: (conversationId: SilanConversationId) => void;
  readonly onAssignConversationToSpace: (
    conversationId: SilanConversationId,
    spaceId: string,
  ) => Promise<unknown>;
  readonly onOpenNewSpace: (seedConvId: SilanConversationId | null) => void;
}) {
  const gt = useGT();
  const personalRecentLabel = gt("Personal & recent", {
    $context: "silan sidebar loose topics section",
  });

  return (
    <section aria-label={personalRecentLabel} data-silan-sidebar-other-topics="">
      <div
        className={cn(
          "flex items-center ps-2.5 pe-1 pb-0.5 text-2xs leading-3.75 font-medium text-muted-foreground",
          isMobile ? "pt-2.5" : "pt-3",
        )}
      >
        <button
          type="button"
          aria-expanded={!otherTopicsCollapsed}
          onClick={onToggleOtherTopicsCollapsed}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <ChevronRightIcon
            aria-hidden="true"
            strokeWidth={1.6}
            className={cn(
              "size-3 shrink-0 transition-transform",
              !otherTopicsCollapsed && "rotate-90",
            )}
          />
          <span className="truncate">{personalRecentLabel}</span>
          {(isMobile || otherTopicsCollapsed) && otherTopics.length > 0 ? (
            <span className="tabular-nums text-muted-foreground">· {otherTopics.length}</span>
          ) : null}
        </button>
        <SidebarIconBtnTooltip label={gt("New topic")}>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("New topic")}
            onClick={onStartLooseTopic}
          >
            <PlusIcon strokeWidth={1.5} />
          </Button>
        </SidebarIconBtnTooltip>
      </div>

      {!otherTopicsCollapsed && otherTopics.length > 0 ? (
        <div className="flex flex-col">
          {shownOtherTopics.map((topic) => {
            const isSelectedTopic = onSilanRoute && activeConversationId === topic.id;
            const isPinnedTopic = pinnedTopicIdSet.has(topic.id);
            const topicConv = conversationById.get(topic.id);
            const isForkedTopic = Boolean(topicConv?.forkedFrom);
            const forkTooltip = topicConv ? formatForkSidebarTooltip(topicConv) : undefined;
            const displayTitle = resolveSilanTopicDisplayTitle({
              title: topic.title,
              messages: conversationDetails.get(topic.id)?.messages,
              fallback: gt("New topic"),
            });
            const topicButton = (
              <button
                type="button"
                aria-current={isSelectedTopic ? "page" : undefined}
                onClick={() => onOpenTopicConversation(topic.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {topic.busy ? (
                  <span data-silan-spin-ring="" aria-hidden="true" className="size-3.5 shrink-0" />
                ) : (
                  <MessageSquareIcon
                    aria-hidden="true"
                    strokeWidth={1.6}
                    className="size-3.5 shrink-0 text-muted-foreground/75"
                  />
                )}
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-xs leading-5",
                    isSelectedTopic
                      ? "font-medium text-foreground"
                      : "text-muted-foreground group-hover/row:text-foreground",
                  )}
                >
                  {displayTitle}
                </span>
                {isForkedTopic ? (
                  <GitForkIcon
                    aria-hidden="true"
                    strokeWidth={1.5}
                    data-silan-fork-cue=""
                    className="size-3 shrink-0 text-muted-foreground/70"
                  />
                ) : null}
              </button>
            );

            return (
              <div
                key={topic.id}
                data-silan-row=""
                data-silan-loose-topic={topic.id}
                data-selected={isSelectedTopic ? "" : undefined}
                className="group/row relative flex min-h-7.5 items-center gap-1 px-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
              >
                {forkTooltip ? (
                  <Tooltip>
                    <TooltipTrigger delay={400} render={topicButton} />
                    <TooltipPopup side="right">{forkTooltip}</TooltipPopup>
                  </Tooltip>
                ) : (
                  topicButton
                )}

                <span className={sidebarRowHoverRevealClass}>
                  <Menu>
                    <SidebarIconBtnTooltip label={gt("More actions")}>
                      <MenuTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt("More actions for {name}", {
                              name: displayTitle,
                            })}
                          />
                        }
                      >
                        <EllipsisIcon strokeWidth={1.5} />
                      </MenuTrigger>
                    </SidebarIconBtnTooltip>
                    <MenuPopup align="end">
                      <MenuItem onClick={() => onTogglePinTopic(topic.id)}>
                        {isPinnedTopic ? sidebarUnpinLabel : sidebarPinLabel}
                      </MenuItem>
                      <MenuSeparator />
                      {visibleSpaceRows.map((sp) => (
                        <MenuItem
                          key={sp.id}
                          onClick={() => void onAssignConversationToSpace(topic.id, sp.id)}
                        >
                          {gt("Move to “{space}”", { space: sp.title })}
                        </MenuItem>
                      ))}
                      {visibleSpaceRows.length > 0 ? <MenuSeparator /> : null}
                      <MenuItem onClick={() => onOpenNewSpace(topic.id)}>
                        {gt("New space with this topic…")}
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                </span>
              </div>
            );
          })}

          {otherTopics.length > defaultTopicLimit ? (
            <button
              type="button"
              onClick={onToggleShowAllOtherTopics}
              className="flex h-7 w-full cursor-pointer items-center rounded-md px-2.5 text-start text-xs text-muted-foreground tabular-nums hover:bg-silan-row hover:text-foreground"
            >
              {showAllOtherTopics
                ? gt("Show fewer topics")
                : gt("Show all {count} topics", { count: otherTopics.length })}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
