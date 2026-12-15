import type { EnvironmentId } from "@t3tools/contracts";
import {
  silanBotRunnerEqual,
  type SilanBotRosterEntry,
  type SilanBotRunner,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";

import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../../components/ui/menu";
import { type deriveProviderInstanceEntries } from "../../../providerInstances";
import { silanEnvironmentSearch } from "../../shell/silanSearch";
import { SilanSpaceSeal } from "../../spaces/SilanSpaceSeal";
import { formatBotShortRoleBadge } from "../BotProposalAndKeepDialogs";
import {
  resolveBotPermissionTier,
  type BotPermissionTier,
  type ResolvedBotJoinedSpace,
} from "../botState.logic";
import { groupRunnerOptionsByProvider } from "../botTemplates.logic";
import {
  BotProviderUnavailableAlert,
  buildRunnerOptions,
  formatBotRunnerLabel,
  SilanMonogramAvatar,
  type BotRunnerUnavailableNotice,
  type SilanModelRunnerOptionConfig,
} from "../SilanBotAvatar";

export function BotPropertyCapsules({
  explicitEnvironmentId,
  bot,
  providerEntries,
  silanModel,
  updatingRunner,
  updatingGovernance,
  runnerNotice,
  runnerUnavailableError,
  joinedSpaces,
  unjoinedSpaces,
  activeGovernanceSpace,
  spaceLocked,
  onSelectGovernanceSpace,
  onSelectPermissionTier,
  onUpdateRunner,
  onQuickJoinSpace,
  onOpenKeepDialog,
  onOpenAccessTab,
}: {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly bot: SilanBotRosterEntry;
  readonly providerEntries: ReturnType<typeof deriveProviderInstanceEntries>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly updatingRunner: boolean;
  readonly updatingGovernance: boolean;
  readonly runnerNotice: string | null;
  readonly runnerUnavailableError: BotRunnerUnavailableNotice | null;
  readonly joinedSpaces: ReadonlyArray<ResolvedBotJoinedSpace>;
  readonly unjoinedSpaces: ReadonlyArray<SilanSpaceEntry>;
  readonly activeGovernanceSpace: ResolvedBotJoinedSpace | null;
  readonly spaceLocked: boolean;
  readonly onSelectGovernanceSpace: (spaceId: SilanSpaceId) => void;
  readonly onSelectPermissionTier: (tier: BotPermissionTier) => Promise<void>;
  readonly onUpdateRunner: (runner: SilanBotRunner) => Promise<void>;
  readonly onQuickJoinSpace: (spaceId: SilanSpaceId) => Promise<void>;
  readonly onOpenKeepDialog: () => void;
  readonly onOpenAccessTab: () => void;
}) {
  const gt = useGT();
  const cliOptions = buildRunnerOptions(providerEntries);
  const cliGroups = groupRunnerOptionsByProvider(cliOptions);
  const isSilanModelActive = bot.defaultRunner.kind === "silanModel";
  const silanModelSubLabel = silanModel?.modelLabel?.trim();

  const defaultRunner = bot.defaultRunner;
  const activeCliGroup =
    defaultRunner.kind === "codingCli"
      ? (cliGroups.find((g) => g.instanceId === String(defaultRunner.instanceId)) ?? null)
      : null;
  const unreadyCurrentCliLabel =
    defaultRunner.kind === "codingCli" && activeCliGroup === null
      ? formatBotRunnerLabel(defaultRunner, providerEntries)
      : null;

  const activeTier: BotPermissionTier | null = activeGovernanceSpace
    ? resolveBotPermissionTier(activeGovernanceSpace)
    : null;
  const canSetTier =
    !updatingGovernance &&
    (activeGovernanceSpace !== null || (!spaceLocked && unjoinedSpaces.length > 0));

  const permissionTiers: ReadonlyArray<{
    readonly id: BotPermissionTier;
    readonly label: string;
  }> = [
    { id: "readOnlyAdvisor", label: gt("Read-only advisor") },
    { id: "isolatedBranch", label: gt("Isolated branch") },
    { id: "leadCoordinator", label: gt("Lead coordinator") },
  ];

  return (
    <div className="flex flex-col gap-2.5 border-y border-border/60 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="w-20 shrink-0 text-xs font-normal text-muted-foreground">
          {gt("Permission")}
        </span>
        <div
          data-testid="bot-permission-capsules"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
        >
          {permissionTiers.map((tier) => {
            const selected = activeTier === tier.id;
            return (
              <button
                key={tier.id}
                type="button"
                data-silan-bot-prop-chip=""
                data-tier={tier.id}
                data-active={selected ? "true" : undefined}
                aria-pressed={selected}
                disabled={!canSetTier}
                onClick={() => {
                  void onSelectPermissionTier(tier.id);
                }}
              >
                {tier.label}
              </button>
            );
          })}

          {joinedSpaces.length > 1 && activeGovernanceSpace ? (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt("Target space for permission tier")}
                    className="ms-1 inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-normal text-muted-foreground hover:bg-silan-row hover:text-foreground"
                  />
                }
              >
                <span className="max-w-28 truncate">{activeGovernanceSpace.title}</span>
                <ChevronDownIcon className="size-3 opacity-70" />
              </MenuTrigger>
              <MenuPopup align="start">
                {joinedSpaces.map((space) => (
                  <MenuItem
                    key={space.spaceId}
                    onClick={() => onSelectGovernanceSpace(space.spaceId)}
                  >
                    <SilanSpaceSeal space={space} size="xs" />
                    <span className="truncate">{space.title}</span>
                    {space.spaceId === activeGovernanceSpace.spaceId ? (
                      <CheckIcon className="ms-auto size-3.5" />
                    ) : null}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="w-20 shrink-0 text-xs font-normal text-muted-foreground">
          {gt("Engine")}
        </span>
        <div
          data-testid="bot-runner-capsules"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            data-silan-bot-prop-chip=""
            data-runner-kind="silanModel"
            data-active={isSilanModelActive ? "true" : undefined}
            aria-pressed={isSilanModelActive}
            disabled={updatingRunner}
            onClick={() => {
              void onUpdateRunner({ kind: "silanModel" });
            }}
          >
            <SilanMonogramAvatar size={13} />
            <span>{gt("Silan model")}</span>
            {isSilanModelActive && silanModelSubLabel ? (
              <span data-silan-mono="" className="opacity-80">
                · {silanModelSubLabel}
              </span>
            ) : null}
          </button>

          {cliGroups.map((group) => {
            const firstOpt = group.options[0];
            if (!firstOpt) return null;
            const isGroupActive =
              bot.defaultRunner.kind === "codingCli" &&
              String(bot.defaultRunner.instanceId) === group.instanceId;
            const activeOpt = isGroupActive
              ? (group.options.find((opt) => silanBotRunnerEqual(opt.runner, bot.defaultRunner)) ??
                firstOpt)
              : firstOpt;

            if (group.options.length > 1 && isGroupActive) {
              return (
                <Menu key={group.instanceId}>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        data-silan-bot-prop-chip=""
                        data-runner-kind="codingCli"
                        data-active="true"
                        aria-pressed={true}
                        disabled={updatingRunner}
                      />
                    }
                  >
                    {firstOpt.entry ? (
                      <ProviderInstanceIcon
                        driverKind={firstOpt.entry.driverKind}
                        displayName={firstOpt.entry.displayName}
                        accentColor={firstOpt.entry.accentColor}
                        acpRegistryIconUrl={firstOpt.entry.acpRegistryIconUrl}
                        size="compact"
                        showBadge={false}
                        className="size-3.5"
                        iconClassName="size-3.5"
                      />
                    ) : null}
                    <span>{group.providerLabel}</span>
                    <span data-silan-mono="" className="opacity-85">
                      · {activeOpt.modelLabel}
                    </span>
                    <ChevronDownIcon className="size-3 opacity-75" />
                  </MenuTrigger>
                  <MenuPopup align="start">
                    {group.options.map((opt) => (
                      <MenuItem
                        key={opt.key}
                        onClick={() => {
                          void onUpdateRunner(opt.runner);
                        }}
                      >
                        <span data-silan-mono="" className="truncate">
                          {opt.modelLabel}
                        </span>
                        {silanBotRunnerEqual(opt.runner, bot.defaultRunner) ? (
                          <CheckIcon className="ms-auto size-3.5" />
                        ) : null}
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              );
            }

            return (
              <button
                key={group.instanceId}
                type="button"
                data-silan-bot-prop-chip=""
                data-runner-kind="codingCli"
                data-active={isGroupActive ? "true" : undefined}
                aria-pressed={isGroupActive}
                disabled={updatingRunner}
                onClick={() => {
                  void onUpdateRunner(activeOpt.runner);
                }}
              >
                {firstOpt.entry ? (
                  <ProviderInstanceIcon
                    driverKind={firstOpt.entry.driverKind}
                    displayName={firstOpt.entry.displayName}
                    accentColor={firstOpt.entry.accentColor}
                    acpRegistryIconUrl={firstOpt.entry.acpRegistryIconUrl}
                    size="compact"
                    showBadge={false}
                    className="size-3.5"
                    iconClassName="size-3.5"
                  />
                ) : null}
                <span>{group.providerLabel}</span>
                {isGroupActive ? (
                  <span data-silan-mono="" className="opacity-85">
                    · {activeOpt.modelLabel}
                  </span>
                ) : null}
              </button>
            );
          })}

          {unreadyCurrentCliLabel ? (
            <span
              data-silan-bot-prop-chip=""
              data-active="true"
              aria-current="true"
              className="pointer-events-none"
            >
              <span>{unreadyCurrentCliLabel.providerLabel}</span>
              <span data-silan-mono="" className="opacity-85">
                · {unreadyCurrentCliLabel.modelLabel}
              </span>
            </span>
          ) : null}
        </div>
      </div>

      {runnerNotice ? (
        <p role="status" data-testid="bot-masthead-runner-notice" className="text-xs text-primary">
          {runnerNotice}
        </p>
      ) : null}
      {runnerUnavailableError ? (
        <BotProviderUnavailableAlert notice={runnerUnavailableError} />
      ) : null}

      <div
        data-testid="bot-joined-spaces-strip"
        className="flex flex-wrap items-center gap-x-3 gap-y-1.5"
      >
        <span className="shrink-0 text-xs font-normal whitespace-nowrap text-muted-foreground">
          {gt("Joined spaces · {count}", { count: joinedSpaces.length })}
        </span>
        <div data-silan-bot-joined-strip="" className="min-w-0 flex-1">
          {joinedSpaces.length === 0 ? (
            <span className="text-xs text-muted-foreground">{gt("Not in any space yet")}</span>
          ) : (
            joinedSpaces.map((space) => (
              <Link
                key={space.spaceId}
                to="/spaces/$spaceId"
                params={{ spaceId: space.spaceId }}
                search={silanEnvironmentSearch(explicitEnvironmentId)}
                data-silan-bot-space-chip={space.access === "readOnly" ? "ro" : ""}
                className="cursor-pointer outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <SilanSpaceSeal space={space} size="xs" />
                <span className="max-w-40 truncate">{space.title}</span>
                <span data-role="">{formatBotShortRoleBadge(space.role, space.access, gt)}</span>
              </Link>
            ))
          )}

          {spaceLocked ? (
            <button
              type="button"
              onClick={onOpenKeepDialog}
              className="ms-auto cursor-pointer text-xs font-medium text-primary hover:underline"
            >
              {gt("Locked to space · Keep as permanent")}
            </button>
          ) : unjoinedSpaces.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className="ms-auto cursor-pointer text-xs font-medium text-primary hover:underline"
                  />
                }
              >
                {gt("+ Join space")}
              </MenuTrigger>
              <MenuPopup align="end">
                {unjoinedSpaces.map((space) => (
                  <MenuItem key={space.id} onClick={() => void onQuickJoinSpace(space.id)}>
                    <SilanSpaceSeal space={space} size="xs" />
                    <span className="truncate">{space.title}</span>
                    {space.mounts.length === 0 ? (
                      <span className="ms-auto text-2xs text-muted-foreground">
                        {gt("0 mounts")}
                      </span>
                    ) : null}
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem onClick={onOpenAccessTab}>{gt("Manage spaces & permissions…")}</MenuItem>
              </MenuPopup>
            </Menu>
          ) : (
            <button
              type="button"
              onClick={onOpenAccessTab}
              className="ms-auto cursor-pointer text-xs font-medium text-primary hover:underline"
            >
              {gt("Spaces & permissions")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
