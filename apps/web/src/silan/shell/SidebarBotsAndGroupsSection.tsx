import type { SilanSidebarBotRow, SilanSidebarGroupRow } from "@t3tools/client-runtime/state/silan";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import { useGT } from "gt-react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import type { ReactElement } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import type { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";
import type { SilanSidebarCompanionEntry } from "./silanSidebarSections.logic";
import {
  SidebarBotRow,
  SidebarGroupRow,
  type SidebarBotMutationKind,
} from "./SidebarCompanionRows";

const DEFAULT_COMPANION_LIMIT = 4;

function IconBtnTooltip({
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

export interface SidebarBotsAndGroupsSectionProps {
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly featuredNowBotId: SilanBotId | null;
  readonly botRosterLoading: boolean;
  readonly companionEntries: ReadonlyArray<SilanSidebarCompanionEntry>;
  readonly waitingBotCount: number;
  readonly groupMetaById: ReadonlyMap<
    string,
    { readonly spaceId: string | null; readonly participantCount: number }
  >;
  readonly companionsCollapsed: boolean;
  readonly showAllCompanions: boolean;
  readonly pendingActionKey: string | null;
  readonly canMutateBot: boolean;
  readonly canMutateGroup: boolean;
  readonly canStopBot: boolean;
  readonly sidebarPinLabel: string;
  readonly sidebarUnpinLabel: string;
  readonly groupBadgeWord: string;
  readonly onToggleCompanionsCollapsed: () => void;
  readonly onToggleShowAllCompanions: () => void;
  readonly onGoToBotHub: (flow: "create" | "draft" | "group", withBotId?: SilanBotId) => void;
  readonly onGoToBot: (botId: SilanBotId, dialog?: "keep" | "rename" | "assign") => void;
  readonly onGoToGroup: (
    groupId: SilanSidebarGroupRow["id"],
    options?: {
      readonly panel?: "manage";
      readonly dialog?: "dissolve" | "addMember" | "rename" | "transferLead";
    },
  ) => void;
  readonly onBotMutation: (
    key: string,
    bot: SilanSidebarBotRow,
    kind: SidebarBotMutationKind,
  ) => Promise<void>;
  readonly onStopGroupTasks: (group: SilanSidebarGroupRow) => Promise<void>;
  readonly onArchiveGroup: (group: SilanSidebarGroupRow) => Promise<void>;
}

export function SidebarBotsAndGroupsSection({
  activeCompanion,
  featuredNowBotId,
  botRosterLoading,
  companionEntries,
  waitingBotCount,
  groupMetaById,
  companionsCollapsed,
  showAllCompanions,
  pendingActionKey,
  canMutateBot,
  canMutateGroup,
  canStopBot,
  sidebarPinLabel,
  sidebarUnpinLabel,
  groupBadgeWord,
  onToggleCompanionsCollapsed,
  onToggleShowAllCompanions,
  onGoToBotHub,
  onGoToBot,
  onGoToGroup,
  onBotMutation,
  onStopGroupTasks,
  onArchiveGroup,
}: SidebarBotsAndGroupsSectionProps) {
  const gt = useGT();
  const companionsLabel = gt("Companions", {
    $context: "silan sidebar companions section",
  });
  const createBotMenuLabel = gt("Create a Bot…", { $context: "silan sidebar bot menu" });
  const draftBotMenuLabel = gt("Draft a Bot…", { $context: "silan sidebar bot menu" });
  const newGroupMenuLabel = gt("New group…", { $context: "silan sidebar bot menu" });

  if (companionEntries.length === 0 && botRosterLoading) {
    return null;
  }

  const addMenuControl = (
    <Menu>
      <IconBtnTooltip label={gt("Add bot or group")}>
        <MenuTrigger
          render={
            <Button size="icon-xs" variant="ghost-muted" aria-label={gt("Add bot or group")} />
          }
        >
          <PlusIcon strokeWidth={1.5} />
        </MenuTrigger>
      </IconBtnTooltip>
      <MenuPopup align="end">
        <MenuItem onClick={() => onGoToBotHub("create")}>{createBotMenuLabel}</MenuItem>
        <MenuItem onClick={() => onGoToBotHub("draft")}>{draftBotMenuLabel}</MenuItem>
        <MenuItem onClick={() => onGoToBotHub("group")}>{newGroupMenuLabel}</MenuItem>
      </MenuPopup>
    </Menu>
  );

  if (companionEntries.length === 0) {
    return (
      <section aria-label={companionsLabel} data-silan-sidebar-companions="">
        <div className="flex h-6.5 items-center ps-2.5 pe-1 pt-2.5 pb-0.5 text-2xs leading-3.75 font-medium text-muted-foreground">
          <span className="truncate">{companionsLabel}</span>
          <span className="flex-1" />
          {addMenuControl}
        </div>
      </section>
    );
  }

  const isEntryActiveOrSelected = (entry: SilanSidebarCompanionEntry): boolean => {
    if (entry.kind === "group") {
      return (
        (activeCompanion?.kind === "group" && activeCompanion.groupId === entry.group.id) ||
        entry.group.ringState !== "idle" ||
        entry.group.runningBotIds.length > 0
      );
    }
    return (
      (activeCompanion?.kind === "bot" && activeCompanion.botId === entry.bot.id) ||
      entry.bot.isBusy ||
      entry.bot.ringState !== "idle"
    );
  };

  const shownEntries = (() => {
    if (showAllCompanions || companionEntries.length <= DEFAULT_COMPANION_LIMIT) {
      return companionEntries;
    }
    const base = companionEntries.slice(0, DEFAULT_COMPANION_LIMIT);
    const seen = new Set(base.map((item) => item.key));
    const extras = companionEntries.filter(
      (item) => !seen.has(item.key) && isEntryActiveOrSelected(item),
    );
    return [...base, ...extras];
  })();

  return (
    <section aria-label={companionsLabel} data-silan-sidebar-companions="">
      <div className="flex items-center ps-2.5 pe-1 pt-3 pb-0.5 text-2xs leading-3.75 font-medium text-muted-foreground">
        <button
          type="button"
          aria-expanded={!companionsCollapsed}
          onClick={onToggleCompanionsCollapsed}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <ChevronRightIcon
            aria-hidden="true"
            strokeWidth={1.6}
            className={cn(
              "size-3 shrink-0 transition-transform",
              !companionsCollapsed && "rotate-90",
            )}
          />
          <span className="truncate">{companionsLabel}</span>
          {companionsCollapsed ? (
            <span className="tabular-nums text-muted-foreground">· {companionEntries.length}</span>
          ) : null}
          {waitingBotCount > 0 ? (
            <span className="shrink-0 font-medium text-silan-ochre-foreground">
              {gt("· {count} waiting", { count: waitingBotCount })}
            </span>
          ) : null}
        </button>
        {addMenuControl}
      </div>

      {!companionsCollapsed ? (
        <div className="flex flex-col">
          {shownEntries.map((entry) =>
            entry.kind === "group" ? (
              <SidebarGroupRow
                key={entry.key}
                group={entry.group}
                activeCompanion={activeCompanion}
                groupMetaById={groupMetaById}
                groupBadgeWord={groupBadgeWord}
                pendingActionKey={pendingActionKey}
                canStopBot={canStopBot}
                canMutateGroup={canMutateGroup}
                onGoToGroup={onGoToGroup}
                onStopGroupTasks={onStopGroupTasks}
                onArchiveGroup={onArchiveGroup}
              />
            ) : (
              <SidebarBotRow
                key={entry.key}
                bot={entry.bot}
                activeCompanion={activeCompanion}
                featuredNowBotId={featuredNowBotId}
                pendingActionKey={pendingActionKey}
                canMutateBot={canMutateBot}
                canStopBot={canStopBot}
                sidebarPinLabel={sidebarPinLabel}
                sidebarUnpinLabel={sidebarUnpinLabel}
                onGoToBotHub={onGoToBotHub}
                onGoToBot={onGoToBot}
                onBotMutation={onBotMutation}
              />
            ),
          )}
          {companionEntries.length > DEFAULT_COMPANION_LIMIT &&
          (showAllCompanions || shownEntries.length < companionEntries.length) ? (
            <button
              type="button"
              onClick={onToggleShowAllCompanions}
              className="flex h-7 w-full cursor-pointer items-center rounded-md px-2.5 text-start text-xs text-muted-foreground hover:bg-silan-row hover:text-foreground"
            >
              {showAllCompanions
                ? gt("Show fewer")
                : gt("Show all ({count})", { count: companionEntries.length })}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
