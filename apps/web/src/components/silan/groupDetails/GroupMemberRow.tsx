import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerOverride,
  SilanBotRunnerScope,
} from "@t3tools/contracts/silan/bots";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";

import type { ProviderInstanceEntry } from "../../../providerInstances";
import {
  formatBotRunnerShortName,
  resolveEffectiveBotRunner,
  type BotAvatarRingState,
} from "../../../silan/bots/botState.logic";
import { BotRunnerOverrideControl, SilanBotAvatar } from "../../../silan/bots/SilanBotAvatar";
import type { silanEnvironmentSearch } from "../../../silan/shell/silanSearch";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";

export function GroupMemberRow({
  group,
  member,
  bot,
  ring,
  envSearch,
  providerEntries,
  runnerOverrides,
  providerLabelsByInstanceId,
  busy,
  onSetMemberRole,
  onRemoveMember,
  onSetMemberRunnerOverride,
}: {
  readonly group: SilanBotGroup;
  readonly member: SilanBotGroup["members"][number];
  readonly bot: SilanBotRosterEntry | undefined;
  readonly ring: BotAvatarRingState;
  readonly envSearch: ReturnType<typeof silanEnvironmentSearch>;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly runnerOverrides: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly providerLabelsByInstanceId: ReadonlyMap<string, string> | undefined;
  readonly busy: boolean;
  readonly onSetMemberRole: (botId: SilanBotId, nextRole: "helper" | "reviewer") => void;
  readonly onRemoveMember: (botId: SilanBotId) => void;
  readonly onSetMemberRunnerOverride: (
    botId: SilanBotId,
    scope: SilanBotRunnerScope,
    nextRunner: SilanBotRunner | null,
  ) => void;
}) {
  const gt = useGT();
  const botName = bot?.name ?? member.botId;

  const statusBadge = (() => {
    switch (ring) {
      case "working":
      case "thinking":
        return {
          label: gt("Working", { $context: "silan group member status" }),
          dotClassName: "bg-foreground",
        };
      case "needsYou":
        return {
          label: gt("Needs approval", { $context: "silan status label" }),
          dotClassName: "bg-silan-ochre",
        };
      case "failed":
        return {
          label: gt("Failed", { $context: "silan status label" }),
          dotClassName: "bg-destructive",
        };
      case "paused":
        return {
          label: gt("Paused", { $context: "silan status label" }),
          dotClassName: "bg-muted-foreground/50",
        };
      default:
        return null;
    }
  })();

  const effective = bot
    ? resolveEffectiveBotRunner({
        bot,
        runnerOverrides,
        groupId: group.id,
        conversationId: group.conversationId,
      })
    : null;
  const runnerName = bot
    ? formatBotRunnerShortName(bot.defaultRunner, providerLabelsByInstanceId, gt("Silan model"))
    : gt("Bot");
  const boundaryShort =
    member.role === "reviewer" ? gt("Strictly read-only") : gt("Isolated branch read & write");

  return (
    <div
      data-testid={`group-member-row-${member.botId}`}
      className="group/member-row flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-xs hover:bg-silan-row"
    >
      <div className="flex items-center gap-2">
        <Link
          to="/bots/$botId"
          params={{ botId: member.botId }}
          search={envSearch}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <SilanBotAvatar seed={bot?.avatar.seed ?? "eng"} state={ring} size={24} alt={botName} />
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="truncate font-medium text-foreground">{botName}</span>
            {statusBadge ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-normal text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${statusBadge.dotClassName}`}
                />
                <span>{statusBadge.label}</span>
              </span>
            ) : null}
          </div>
        </Link>

        {group.lifecycle === "active" ? (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  disabled={busy}
                  aria-label={gt("Role for {name}", { name: botName })}
                  data-silan-grp-role-sel={member.role === "reviewer" ? "ro" : ""}
                />
              }
            >
              <span>{member.role === "reviewer" ? gt("Reviewing") : gt("Helping")}</span>
              <ChevronDownIcon className="size-3 opacity-75" strokeWidth={1.7} />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => onSetMemberRole(member.botId, "helper")}>
                <span className="flex-1">{gt("Helping · Isolated branch")}</span>
                {member.role === "helper" ? <CheckIcon className="size-3.5" /> : null}
              </MenuItem>
              <MenuItem onClick={() => onSetMemberRole(member.botId, "reviewer")}>
                <span className="flex-1">{gt("Reviewing · Strictly read-only")}</span>
                {member.role === "reviewer" ? <CheckIcon className="size-3.5" /> : null}
              </MenuItem>
              {group.members.length > 1 ? (
                <>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={() => onRemoveMember(member.botId)}>
                    {gt("Remove from Group")}
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : (
          <span data-silan-grp-role-sel={member.role === "reviewer" ? "ro" : ""}>
            {member.role === "reviewer" ? gt("Reviewing") : gt("Helping")}
          </span>
        )}
      </div>

      <div className="ps-8">
        {bot && effective && group.lifecycle === "active" ? (
          <BotRunnerOverrideControl
            bot={bot}
            effectiveRunner={effective.runner}
            isOverride={effective.isOverride}
            entries={providerEntries}
            disabled={busy}
            scopeLabel={gt("Use for this Group")}
            subtitleSuffix={boundaryShort}
            onSelectRunner={(nextRunner) =>
              onSetMemberRunnerOverride(bot.id, { kind: "group", groupId: group.id }, nextRunner)
            }
            onResetDefault={() =>
              onSetMemberRunnerOverride(
                bot.id,
                effective.overrideScope ?? { kind: "group", groupId: group.id },
                null,
              )
            }
          />
        ) : (
          <div className="truncate text-2xs text-muted-foreground">
            {runnerName} · {boundaryShort}
          </div>
        )}
      </div>
    </div>
  );
}
