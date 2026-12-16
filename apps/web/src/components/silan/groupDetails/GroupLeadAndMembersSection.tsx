import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerOverride,
  SilanBotRunnerScope,
  SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import { useGT } from "gt-react";
import { BotIcon, CheckIcon, PlusIcon } from "lucide-react";

import type { ProviderInstanceEntry } from "../../../providerInstances";
import {
  deriveBotAvatarRingState,
  type BotAvatarRingState,
} from "../../../silan/bots/botState.logic";
import { SilanBotAvatar, SilanMonogramAvatar } from "../../../silan/bots/SilanBotAvatar";
import type { silanEnvironmentSearch } from "../../../silan/shell/silanSearch";
import { ThreadDetailsSection } from "../../chat/ThreadDetailsSection";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../ui/menu";
import { TopicSectionHeading } from "../topicDetails/TopicSectionHeading";
import { GroupMemberRow } from "./GroupMemberRow";

export function GroupLeadAndMembersSection({
  group,
  bots,
  botsById,
  envSearch,
  providerEntries,
  runnerOverrides,
  providerLabelsByInstanceId,
  runningBotIds,
  waitingBotIds,
  busy,
  onChangeLead,
  onSetMemberRole,
  onRemoveMember,
  onInviteBot,
  onSetMemberRunnerOverride,
  onRequestCreateBot,
}: {
  readonly group: SilanBotGroup;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly envSearch: ReturnType<typeof silanEnvironmentSearch>;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly runnerOverrides: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly providerLabelsByInstanceId: ReadonlyMap<string, string> | undefined;
  readonly runningBotIds: ReadonlySet<SilanBotId> | undefined;
  readonly waitingBotIds: ReadonlySet<SilanBotId> | undefined;
  readonly busy: boolean;
  readonly onChangeLead: (nextLead: SilanProjectLead) => void;
  readonly onSetMemberRole: (botId: SilanBotId, nextRole: "helper" | "reviewer") => void;
  readonly onRemoveMember: (botId: SilanBotId) => void;
  readonly onInviteBot: (botId: SilanBotId) => void;
  readonly onSetMemberRunnerOverride: (
    botId: SilanBotId,
    scope: SilanBotRunnerScope,
    nextRunner: SilanBotRunner | null,
  ) => void;
  readonly onRequestCreateBot?: ((tab: "template" | "silan") => void) | undefined;
}) {
  const gt = useGT();
  const leadName =
    group.lead.kind === "silan"
      ? "Silan"
      : (botsById.get(group.lead.botId)?.name ?? group.lead.botId);
  const activeBotsForLead = bots.filter((bot) => bot.lifecycle === "active");
  const availableBotsToAdd = bots.filter(
    (bot) => bot.lifecycle === "active" && !group.members.some((member) => member.botId === bot.id),
  );

  const resolveMemberRing = (
    botId: SilanBotId,
    bot: SilanBotRosterEntry | undefined,
  ): BotAvatarRingState => {
    if (waitingBotIds?.has(botId)) return "needsYou";
    if (runningBotIds?.has(botId)) return "working";
    return bot ? deriveBotAvatarRingState(bot) : "idle";
  };

  const addMemberAction =
    group.lifecycle === "active" &&
    (availableBotsToAdd.length > 0 || onRequestCreateBot !== undefined) ? (
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              disabled={busy}
              data-silan-txt-act=""
              aria-label={gt("Add member to group")}
              className="text-2xs disabled:opacity-50"
            />
          }
        >
          {gt("+ Add member")}
        </MenuTrigger>
        <MenuPopup align="end">
          {availableBotsToAdd.length > 0 ? (
            <MenuGroup>
              <MenuGroupLabel>{gt("Existing Bots")}</MenuGroupLabel>
              {availableBotsToAdd.map((bot) => (
                <MenuItem key={bot.id} onClick={() => onInviteBot(bot.id)}>
                  <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                  <span className="truncate">{bot.name}</span>
                </MenuItem>
              ))}
            </MenuGroup>
          ) : null}
          {onRequestCreateBot ? (
            <>
              {availableBotsToAdd.length > 0 ? <MenuSeparator /> : null}
              <MenuItem onClick={() => onRequestCreateBot("template")}>
                <PlusIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <span className="font-medium text-foreground">
                  {gt("New from template & invite…")}
                </span>
              </MenuItem>
              <MenuItem onClick={() => onRequestCreateBot("silan")}>
                <BotIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <span>{gt("Ask Silan to draft a member")}</span>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    ) : null;

  return (
    <>
      <ThreadDetailsSection
        headingId="silan-group-lead-heading"
        title={gt("Single accountable lead")}
        actions={
          group.lifecycle === "active" ? (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    disabled={busy}
                    data-silan-txt-act=""
                    aria-label={gt("Transfer lead")}
                    className="text-2xs disabled:opacity-50"
                  />
                }
              >
                {gt("Transfer lead…")}
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => onChangeLead({ kind: "silan" })}>
                  <SilanMonogramAvatar size={18} />
                  <span className="flex-1">Silan</span>
                  {group.lead.kind === "silan" ? <CheckIcon className="size-3.5" /> : null}
                </MenuItem>
                {activeBotsForLead.map((bot) => {
                  const isCurrent = group.lead.kind === "bot" && group.lead.botId === bot.id;
                  return (
                    <MenuItem
                      key={bot.id}
                      onClick={() => onChangeLead({ kind: "bot", botId: bot.id })}
                    >
                      <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                      <span className="flex-1 truncate">{bot.name}</span>
                      {isCurrent ? <CheckIcon className="size-3.5" /> : null}
                    </MenuItem>
                  );
                })}
              </MenuPopup>
            </Menu>
          ) : null
        }
      >
        <div className="flex min-h-8 items-center gap-2 px-2.5 py-1 text-xs">
          {group.lead.kind === "silan" ? (
            <SilanMonogramAvatar size={22} />
          ) : (
            <SilanBotAvatar
              seed={botsById.get(group.lead.botId)?.avatar.seed ?? "eng"}
              state={resolveMemberRing(group.lead.botId, botsById.get(group.lead.botId))}
              size={22}
            />
          )}
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{leadName}</span>
          <span className="shrink-0 text-2xs text-muted-foreground">
            {gt("Coordinates tasks & merges")}
          </span>
        </div>
      </ThreadDetailsSection>

      <ThreadDetailsSection
        headingId="silan-group-members-section-heading"
        title={gt("Members & status")}
        showHeading={false}
      >
        <TopicSectionHeading
          id="silan-group-members-heading"
          label={gt("Members & status")}
          count={group.members.length}
          action={addMemberAction}
        />
        <div className="flex flex-col gap-0.5">
          {group.members.map((member) => {
            const bot = botsById.get(member.botId);
            return (
              <GroupMemberRow
                key={member.botId}
                group={group}
                member={member}
                bot={bot}
                ring={resolveMemberRing(member.botId, bot)}
                envSearch={envSearch}
                providerEntries={providerEntries}
                runnerOverrides={runnerOverrides}
                providerLabelsByInstanceId={providerLabelsByInstanceId}
                busy={busy}
                onSetMemberRole={onSetMemberRole}
                onRemoveMember={onRemoveMember}
                onSetMemberRunnerOverride={onSetMemberRunnerOverride}
              />
            );
          })}
        </div>
      </ThreadDetailsSection>
    </>
  );
}
