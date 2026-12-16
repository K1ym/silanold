import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerOverride,
  SilanBotRunnerScope,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, PlusIcon, UsersIcon } from "lucide-react";

import type { deriveProviderInstanceEntries } from "../../../providerInstances";
import { resolveEffectiveBotRunner } from "../../../silan/bots/botState.logic";
import {
  BotProviderUnavailableAlert,
  BotRunnerOverrideControl,
  type BotRunnerUnavailableNotice,
} from "../../../silan/bots/SilanBotAvatar";
import {
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
} from "../../../silan/settings/silanUsageFormat.logic";
import { SilanCompanionAvatar } from "../../../silan/silanAvatars";
import { ThreadDetailsControl } from "../../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../../chat/ThreadDetailsSection";
import { Button } from "../../ui/button";
import { Menu, MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuPopup } from "../../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import type {
  SilanTopicDetailsItem,
  SilanTopicDetailsVisibility,
  summarizeSilanTopicUsage,
} from "../SilanRightPanel.logic";
import type { TopicBotSummary } from "../SilanTopicDetailsCard";
import type { TopicContextWindowBreakdown } from "./topicContextAndMounts.logic";
import { TopicContextWindowScale } from "./TopicContextWindowScale";

export function TopicBotsAndUsageSection({
  environmentId,
  conversationId,
  showBots,
  showUsage,
  hasActiveBotsForGroup,
  activeGroup,
  topicBots,
  allBotsById,
  runnerOverrides,
  providerEntries,
  updatingBotRunnerId,
  botRunnerError,
  botRunnerUnavailableError,
  usageSummary,
  contextWindowBreakdown,
  silanModelLabel,
  onOpenCreateGroup,
  onSetBotRunnerOverride,
  onRememberSelection,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly showBots: boolean;
  readonly showUsage: boolean;
  readonly hasActiveBotsForGroup: boolean;
  readonly activeGroup: SilanBotGroup | null;
  readonly topicBots: ReadonlyArray<TopicBotSummary>;
  readonly allBotsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly providerEntries: ReturnType<typeof deriveProviderInstanceEntries>;
  readonly updatingBotRunnerId: SilanBotId | null;
  readonly botRunnerError: string | null;
  readonly botRunnerUnavailableError: BotRunnerUnavailableNotice | null;
  readonly usageSummary: ReturnType<typeof summarizeSilanTopicUsage>;
  readonly contextWindowBreakdown: TopicContextWindowBreakdown;
  readonly silanModelLabel?: string | null | undefined;
  readonly onOpenCreateGroup: () => void;
  readonly onSetBotRunnerOverride: (
    botId: SilanBotId,
    scope: SilanBotRunnerScope,
    nextRunner: SilanBotRunner | null,
  ) => void;
  readonly onRememberSelection: () => void;
}) {
  const gt = useGT();

  return (
    <>
      {showBots ? (
        <ThreadDetailsSection
          headingId="silan-topic-bots-heading"
          title={gt("Bots in this topic")}
          actions={
            hasActiveBotsForGroup ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt("Start a Group")}
                      onClick={onOpenCreateGroup}
                    >
                      <PlusIcon className="size-3.5" />
                    </Button>
                  }
                />
                <TooltipPopup side="left">{gt("Start a Group")}</TooltipPopup>
              </Tooltip>
            ) : null
          }
        >
          <div className="flex flex-col gap-0.5">
            {activeGroup ? (
              <ThreadDetailsControl
                render={
                  <Link
                    to="/groups/$groupId"
                    params={{ groupId: activeGroup.id }}
                    search={{ environmentId }}
                    onClick={onRememberSelection}
                  />
                }
              >
                <UsersIcon className="size-3.5 text-primary" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium">
                  {activeGroup.title}
                </span>
                <ArrowUpRightIcon className="size-3 text-muted-foreground" />
              </ThreadDetailsControl>
            ) : null}

            {topicBots.length > 0 ? (
              topicBots.map((bot) => {
                const botEntry = allBotsById.get(bot.botId);
                const effective = botEntry
                  ? resolveEffectiveBotRunner({
                      bot: botEntry,
                      runnerOverrides,
                      groupId: activeGroup?.id ?? null,
                      conversationId,
                    })
                  : null;
                const writeScope: SilanBotRunnerScope = activeGroup
                  ? { kind: "group", groupId: activeGroup.id }
                  : { kind: "conversation", conversationId };

                return (
                  <div
                    key={bot.botId}
                    data-testid={`topic-bot-row-${bot.botId}`}
                    className="flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-xs hover:bg-silan-row"
                  >
                    <Link
                      to="/bots/$botId"
                      params={{ botId: bot.botId }}
                      search={{ environmentId }}
                      onClick={onRememberSelection}
                      className="flex min-w-0 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <SilanCompanionAvatar avatar={bot.avatar} state={bot.state} diameterPx={18} />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {bot.name}
                      </span>
                      <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">
                        {bot.headline}
                      </span>
                    </Link>

                    {botEntry && effective ? (
                      <div className="ps-6.5">
                        <BotRunnerOverrideControl
                          bot={botEntry}
                          effectiveRunner={effective.runner}
                          isOverride={effective.isOverride}
                          entries={providerEntries}
                          disabled={updatingBotRunnerId !== null}
                          scopeLabel={
                            activeGroup ? gt("Use for this Group") : gt("Use for this topic")
                          }
                          onSelectRunner={(nextRunner) =>
                            onSetBotRunnerOverride(botEntry.id, writeScope, nextRunner)
                          }
                          onResetDefault={() =>
                            onSetBotRunnerOverride(
                              botEntry.id,
                              effective.overrideScope ?? writeScope,
                              null,
                            )
                          }
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })
            ) : !activeGroup ? (
              <p className="px-2.5 py-0.5 text-xs text-muted-foreground">
                <T>Just Silan right now.</T>
              </p>
            ) : null}
            {botRunnerUnavailableError ? (
              <BotProviderUnavailableAlert
                notice={botRunnerUnavailableError}
                className="px-2.5 pt-1"
              />
            ) : botRunnerError ? (
              <p role="alert" className="px-2.5 pt-1 text-xs text-destructive">
                {botRunnerError}
              </p>
            ) : null}
          </div>
        </ThreadDetailsSection>
      ) : null}

      {showUsage ? (
        <>
          <TopicContextWindowScale
            breakdown={contextWindowBreakdown}
            modelLabel={silanModelLabel}
          />
          {usageSummary.totalRuns > 0 ? (
            <ThreadDetailsSection
              headingId="silan-topic-usage-heading"
              title={gt("Usage")}
              showHeading={false}
            >
              <div className="flex flex-col gap-0.5">
                {usageSummary.actors.map((actor) => (
                  <Link
                    key={actor.actorId}
                    to="/settings/usage"
                    onClick={onRememberSelection}
                    className="flex h-6 items-center justify-between gap-2 rounded-lg px-2.5 text-xs hover:bg-silan-row outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="flex min-w-0 items-baseline gap-1.5 truncate text-muted-foreground">
                      <span className="truncate">{actor.label}</span>
                      {actor.costUsd !== null ? (
                        <span
                          data-silan-mono=""
                          className="shrink-0 text-2xs text-muted-foreground/75"
                        >
                          {formatSilanCompactTokens(actor.totalTokens)}
                        </span>
                      ) : null}
                    </span>
                    <span data-silan-mono="" className="shrink-0 text-foreground/85">
                      {actor.costUsd !== null
                        ? formatSilanCostUsd(actor.costUsd)
                        : `${formatSilanCompactTokens(actor.totalTokens)} tok`}
                    </span>
                  </Link>
                ))}
                <Link
                  to="/settings/usage"
                  onClick={onRememberSelection}
                  className="mt-0.5 flex h-6 items-center justify-between gap-2 border-t border-border/60 px-2.5 pt-1 text-xs font-medium hover:bg-silan-row outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="flex min-w-0 items-baseline gap-1.5 truncate text-muted-foreground">
                    <span className="truncate">{gt("Topic total")}</span>
                    {usageSummary.cacheHitRate !== null ? (
                      <span className="shrink-0 text-2xs font-normal text-muted-foreground/80">
                        {gt("· Cache {rate}", {
                          rate: formatSilanCacheHitRate(usageSummary.cacheHitRate),
                        })}
                      </span>
                    ) : null}
                  </span>
                  <span data-silan-mono="" className="shrink-0 text-foreground">
                    {usageSummary.totalCostUsd !== null
                      ? formatSilanCostUsd(usageSummary.totalCostUsd)
                      : `${formatSilanCompactTokens(usageSummary.totalTokens)} tok`}
                  </span>
                </Link>
                {usageSummary.unpricedRunCount > 0 ? (
                  <p className="px-2.5 pt-0.5 text-2xs text-muted-foreground">
                    <T>Unreported costs show token usage only.</T>
                  </p>
                ) : null}
                <Link
                  to="/settings/usage"
                  onClick={onRememberSelection}
                  className="mt-0.5 flex h-6 items-center justify-between gap-2 rounded-lg px-2.5 text-2xs text-primary hover:bg-silan-row outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span>
                    <T>View all usage</T>
                  </span>
                  <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden />
                </Link>
              </div>
            </ThreadDetailsSection>
          ) : null}
        </>
      ) : null}
    </>
  );
}

export function TopicDetailsContextMenu({
  point,
  visibility,
  onClose,
  onToggleItem,
}: {
  readonly point: { readonly x: number; readonly y: number } | null;
  readonly visibility: SilanTopicDetailsVisibility;
  readonly onClose: () => void;
  readonly onToggleItem: (item: SilanTopicDetailsItem) => void;
}) {
  const gt = useGT();
  const itemLabels: Record<SilanTopicDetailsItem, string> = {
    workspace: gt("Space & Git"),
    deliverables: gt("Deliverables"),
    understanding: gt("Understanding"),
    memoriesAndNotes: gt("Memory"),
    bots: gt("Bots in this topic"),
    usage: gt("Context & usage"),
  };

  return (
    <Menu
      open={point !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <MenuPopup
        align="start"
        side="bottom"
        sideOffset={2}
        anchor={
          point === null
            ? undefined
            : {
                getBoundingClientRect: () => new DOMRect(point.x, point.y, 0, 0),
              }
        }
      >
        <MenuGroup>
          <MenuGroupLabel>{gt("Show in This topic")}</MenuGroupLabel>
          {(Object.keys(itemLabels) as SilanTopicDetailsItem[]).map((item) => {
            const checked = visibility[item];
            const isOnlyVisible = checked && Object.values(visibility).filter(Boolean).length === 1;
            return (
              <MenuCheckboxItem
                key={item}
                checked={checked}
                closeOnClick={false}
                disabled={isOnlyVisible}
                onCheckedChange={() => onToggleItem(item)}
              >
                {itemLabels[item]}
              </MenuCheckboxItem>
            );
          })}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
