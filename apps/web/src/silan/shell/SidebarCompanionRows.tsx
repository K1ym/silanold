import type {
  SilanSidebarBotRow,
  SilanSidebarBotSubtitle,
  SilanSidebarGroupRow,
} from "@t3tools/client-runtime/state/silan";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import { useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import type { ReactElement } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { SilanCompanionAvatar, SilanGroupAvatar } from "../silanAvatars";
import type { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";

const rowHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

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

function formatBotCompactStatus(
  subtitle: SilanSidebarBotSubtitle | null,
  gt: ReturnType<typeof useGT>,
): { readonly text: string; readonly tone: "muted" | "ochre" | "brick" } | null {
  if (!subtitle) return null;
  switch (subtitle.kind) {
    case "activity":
      return { text: subtitle.headline, tone: subtitle.tone };
    case "hold":
      switch (subtitle.reason) {
        case "manual":
          return { text: gt("Paused", { $context: "silan bot hold badge" }), tone: "muted" };
        case "consecutiveFailures":
          return {
            text: gt("Paused after failures", { $context: "silan bot hold badge" }),
            tone: "brick",
          };
        case "budgetExceeded":
          return {
            text: gt("Paused at daily limit", { $context: "silan bot hold badge" }),
            tone: "ochre",
          };
        case "boundaryViolation":
          return {
            text: gt("Paused on boundary check", { $context: "silan bot hold badge" }),
            tone: "ochre",
          };
      }
      break;
    case "temporaryOrigin":
      return null;
  }
}

export type SidebarBotMutationKind =
  | { readonly type: "stop" }
  | { readonly type: "pin" }
  | { readonly type: "pauseResume" }
  | { readonly type: "remove" };

export function SidebarBotRow({
  bot,
  activeCompanion,
  featuredNowBotId,
  pendingActionKey,
  canMutateBot,
  canStopBot,
  sidebarPinLabel,
  sidebarUnpinLabel,
  onGoToBotHub,
  onGoToBot,
  onBotMutation,
}: {
  readonly bot: SilanSidebarBotRow;
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly featuredNowBotId: SilanBotId | null;
  readonly pendingActionKey: string | null;
  readonly canMutateBot: boolean;
  readonly canStopBot: boolean;
  readonly sidebarPinLabel: string;
  readonly sidebarUnpinLabel: string;
  readonly onGoToBotHub: (flow: "create" | "draft" | "group", withBotId?: SilanBotId) => void;
  readonly onGoToBot: (botId: SilanBotId, dialog?: "keep" | "rename" | "assign") => void;
  readonly onBotMutation: (
    key: string,
    bot: SilanSidebarBotRow,
    kind: SidebarBotMutationKind,
  ) => Promise<void>;
}) {
  const gt = useGT();
  const isSelected = activeCompanion?.kind === "bot" && activeCompanion.botId === bot.id;
  const isNowLinked = !isSelected && featuredNowBotId === bot.id;
  const statusNote = formatBotCompactStatus(bot.subtitle, gt);
  const isTemporary = bot.tenancy === "temporary";

  const tooltipText = statusNote
    ? `${bot.name} · ${statusNote.text}`
    : bot.summary
      ? `${bot.runnerLabel} · ${bot.summary}`
      : null;

  const rowButton = (
    <button
      type="button"
      aria-current={isSelected ? "page" : undefined}
      onClick={() => onGoToBot(bot.id)}
      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <SilanCompanionAvatar avatar={bot.avatar} diameterPx={18} state={bot.ringState} />
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-xs leading-5",
          isSelected
            ? "font-medium text-foreground"
            : bot.ringState !== "idle"
              ? "text-foreground"
              : "text-muted-foreground group-hover/row:text-foreground",
        )}
      >
        {bot.name}
      </span>
      {statusNote ? (
        <span
          className={cn(
            "max-w-22 shrink-0 truncate text-2xs leading-4 group-hover/row:hidden",
            statusNote.tone === "ochre"
              ? "text-silan-ochre-foreground"
              : statusNote.tone === "brick"
                ? "text-destructive"
                : "text-muted-foreground",
          )}
        >
          {statusNote.text}
        </span>
      ) : null}
    </button>
  );

  return (
    <div
      data-silan-row=""
      data-silan-bot-row={bot.id}
      data-selected={isSelected ? "" : undefined}
      data-now-linked={isNowLinked ? "" : undefined}
      className="group/row relative flex min-h-7.5 items-center gap-1 px-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
    >
      {tooltipText ? (
        <Tooltip>
          <TooltipTrigger render={rowButton} />
          <TooltipPopup side="right">{tooltipText}</TooltipPopup>
        </Tooltip>
      ) : (
        rowButton
      )}
      <div className="flex shrink-0 items-center gap-1 text-xs">
        {isTemporary ? (
          <InlineButton onClick={() => onGoToBot(bot.id, "keep")}>
            {gt("Keep", { $context: "silan keep temporary bot" })}
          </InlineButton>
        ) : null}
        <span className={rowHoverRevealClass}>
          <Menu>
            <IconBtnTooltip label={gt("More actions")}>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("More actions for {name}", { name: bot.name })}
                    disabled={pendingActionKey !== null}
                  />
                }
              >
                <EllipsisIcon strokeWidth={1.5} />
              </MenuTrigger>
            </IconBtnTooltip>
            <MenuPopup align="end">
              {bot.isBusy && canStopBot ? (
                <>
                  <MenuItem
                    onClick={() => void onBotMutation(`stop:${bot.id}`, bot, { type: "stop" })}
                  >
                    {gt("Stop")}
                  </MenuItem>
                  <MenuSeparator />
                </>
              ) : null}
              <MenuItem onClick={() => onGoToBotHub("group", bot.id)}>
                {gt("Add to group")}
              </MenuItem>
              {canMutateBot && bot.tenancy === "permanent" ? (
                <MenuItem onClick={() => void onBotMutation(`pin:${bot.id}`, bot, { type: "pin" })}>
                  {bot.pinned ? sidebarUnpinLabel : sidebarPinLabel}
                </MenuItem>
              ) : null}
              {canMutateBot ? (
                <MenuItem
                  onClick={() =>
                    void onBotMutation(`pause:${bot.id}`, bot, { type: "pauseResume" })
                  }
                >
                  {bot.lifecycle === "paused"
                    ? gt("Resume", { $context: "silan bot menu resume" })
                    : gt("Pause", { $context: "silan bot menu pause" })}
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => onGoToBot(bot.id, "rename")}>{gt("Rename")}</MenuItem>
              {canMutateBot ? (
                <>
                  <MenuSeparator />
                  <MenuItem
                    variant="destructive"
                    onClick={() => void onBotMutation(`remove:${bot.id}`, bot, { type: "remove" })}
                  >
                    {gt("Remove")}
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </span>
      </div>
    </div>
  );
}

export function SidebarGroupRow({
  group,
  activeCompanion,
  groupMetaById,
  groupBadgeWord,
  pendingActionKey,
  canStopBot,
  canMutateGroup,
  onGoToGroup,
  onStopGroupTasks,
  onArchiveGroup,
}: {
  readonly group: SilanSidebarGroupRow;
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly groupMetaById: ReadonlyMap<
    string,
    { readonly spaceId: string | null; readonly participantCount: number }
  >;
  readonly groupBadgeWord: string;
  readonly pendingActionKey: string | null;
  readonly canStopBot: boolean;
  readonly canMutateGroup: boolean;
  readonly onGoToGroup: (
    groupId: SilanSidebarGroupRow["id"],
    options?: {
      readonly panel?: "manage";
      readonly dialog?: "dissolve" | "addMember" | "rename" | "transferLead";
    },
  ) => void;
  readonly onStopGroupTasks: (group: SilanSidebarGroupRow) => Promise<void>;
  readonly onArchiveGroup: (group: SilanSidebarGroupRow) => Promise<void>;
}) {
  const gt = useGT();
  const isSelected = activeCompanion?.kind === "group" && activeCompanion.groupId === group.id;
  const meta = groupMetaById.get(group.id);
  const count =
    meta?.participantCount ??
    (group.subtitle.kind === "leadSummary" ? group.subtitle.memberCount : undefined);

  return (
    <div
      data-silan-row=""
      data-silan-group-row={group.id}
      data-selected={isSelected ? "" : undefined}
      className="group/row relative flex min-h-7.5 items-center gap-1 px-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
    >
      <button
        type="button"
        aria-current={isSelected ? "page" : undefined}
        onClick={() => onGoToGroup(group.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <SilanGroupAvatar
          front={group.frontAvatar}
          back={group.backAvatar}
          state={group.ringState}
        />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs leading-5",
            isSelected
              ? "font-medium text-foreground"
              : "text-muted-foreground group-hover/row:text-foreground",
          )}
        >
          {group.title}
        </span>
        <span className="shrink-0 text-2xs leading-4 text-muted-foreground tabular-nums group-hover/row:hidden">
          {count !== undefined ? `${groupBadgeWord} · ${count}` : groupBadgeWord}
        </span>
      </button>
      <span className={rowHoverRevealClass}>
        <Menu>
          <IconBtnTooltip label={gt("More actions")}>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("More actions for {name}", { name: group.title })}
                  disabled={pendingActionKey !== null}
                />
              }
            >
              <EllipsisIcon strokeWidth={1.5} />
            </MenuTrigger>
          </IconBtnTooltip>
          <MenuPopup align="end">
            <MenuItem onClick={() => onGoToGroup(group.id, { panel: "manage" })}>
              {gt("Manage group…")}
            </MenuItem>
            <MenuItem
              onClick={() => onGoToGroup(group.id, { panel: "manage", dialog: "addMember" })}
            >
              {gt("Add member…", { $context: "silan group menu" })}
            </MenuItem>
            <MenuItem onClick={() => onGoToGroup(group.id, { panel: "manage", dialog: "rename" })}>
              {gt("Rename")}
            </MenuItem>
            {group.runningBotIds.length > 0 && canStopBot ? (
              <MenuItem onClick={() => void onStopGroupTasks(group)}>
                {gt("Stop running tasks")}
              </MenuItem>
            ) : null}
            {canMutateGroup ? (
              <MenuItem onClick={() => void onArchiveGroup(group)}>{gt("Archive group")}</MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem
              variant="destructive"
              onClick={() => onGoToGroup(group.id, { dialog: "dissolve" })}
            >
              {gt("Dissolve group")}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </span>
    </div>
  );
}
