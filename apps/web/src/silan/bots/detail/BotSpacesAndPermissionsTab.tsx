import { type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotAssignAuthority,
  SilanBotProjectRole,
  SilanBotRosterEntry,
  SilanBotRunner,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { useGT } from "gt-react";
import { PauseIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { randomUUID } from "../../../lib/utils";
import { type deriveProviderInstanceEntries } from "../../../providerInstances";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SilanSpaceSeal } from "../../spaces/SilanSpaceSeal";
import { formatBotRoleLabel } from "../BotProposalAndKeepDialogs";
import { extractBotCommandErrorMessage, silanBots } from "../botOperations";
import { isTemporaryBotSpaceLocked, type ResolvedBotJoinedSpace } from "../botState.logic";
import {
  BotProviderUnavailableAlert,
  BotRunnerSelect,
  type BotRunnerUnavailableNotice,
  type SilanModelRunnerOptionConfig,
} from "../SilanBotAvatar";

function formatSpaceBoundarySubtitle(
  space: ResolvedBotJoinedSpace,
  gt: (text: string, vars?: Record<string, unknown>) => string,
): string {
  if (space.access === "readOnly" || space.role === "reviewer") {
    return gt("Read-only review; file edits blocked.");
  }
  if (space.isPureResearch) {
    return gt("Notes and topics only (no folder mounted).");
  }
  if (space.role === "lead") {
    return gt("Coordinates tasks in an isolated copy · up to {count} helpers.", {
      count: space.maxHelpers,
    });
  }
  return gt("Edits files in an isolated copy · up to {count} helpers.", {
    count: space.maxHelpers,
  });
}

export function BotSpacesAndPermissionsTab({
  environmentId,
  bot,
  spaces,
  joinedSpaces,
  providerEntries,
  silanModel,
  updatingRunner,
  runnerNotice,
  runnerUnavailableError,
  onUpdateRunner,
  onResumeBot,
  onPauseBot,
  onOpenKeepDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: SilanBotRosterEntry;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly joinedSpaces: ReadonlyArray<ResolvedBotJoinedSpace>;
  readonly providerEntries: ReturnType<typeof deriveProviderInstanceEntries>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly updatingRunner: boolean;
  readonly runnerNotice: string | null;
  readonly runnerUnavailableError: BotRunnerUnavailableNotice | null;
  readonly onUpdateRunner: (runner: SilanBotRunner) => Promise<void>;
  readonly onResumeBot: () => Promise<void>;
  readonly onPauseBot: () => Promise<void>;
  readonly onOpenKeepDialog: () => void;
}) {
  const gt = useGT();
  const setSpaceGovernance = useAtomCommand(silanBots.setSpaceGovernance, {
    reportFailure: false,
  });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });

  const [dailyLimitDraft, setDailyLimitDraft] = useState<string>(
    bot.budgetPolicy.dailyCostUsdLimit !== undefined
      ? String(bot.budgetPolicy.dailyCostUsdLimit)
      : "",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const spaceLocked = isTemporaryBotSpaceLocked(bot);
  const joinedIds = new Set(joinedSpaces.map((s) => s.spaceId));
  const unjoinedSpaces = spaces.filter((space) => !joinedIds.has(space.id));

  const handleUpsertSpaceMembership = async (
    spaceId: SilanSpaceId,
    role: SilanBotProjectRole,
    whoCanAssign?: SilanBotAssignAuthority,
  ) => {
    setErrorMessage(null);
    const res = await setSpaceGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        spaceId,
        memberships: [
          {
            operation: "upsert",
            botId: bot.id,
            role,
            access: role === "reviewer" ? "readOnly" : "workspaceWrite",
            ...(whoCanAssign ? { whoCanAssign } : {}),
          },
        ],
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setErrorMessage(err);
  };

  const handleRemoveSpaceMembership = async (spaceId: SilanSpaceId) => {
    setErrorMessage(null);
    const res = await setSpaceGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        spaceId,
        memberships: [
          {
            operation: "remove",
            botId: bot.id,
          },
        ],
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setErrorMessage(err);
  };

  const handleSaveBudget = async (nextMaxFailures: number, nextDailyUsd: number | undefined) => {
    setErrorMessage(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          budgetPolicy: {
            maxConsecutiveFailures: Math.min(10, Math.max(1, nextMaxFailures)),
            ...(bot.budgetPolicy.dailyRunLimit !== undefined
              ? { dailyRunLimit: bot.budgetPolicy.dailyRunLimit }
              : {}),
            ...(nextDailyUsd !== undefined && nextDailyUsd > 0
              ? { dailyCostUsdLimit: nextDailyUsd }
              : {}),
          },
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setErrorMessage(err);
  };

  return (
    <div className="flex flex-col gap-6" data-testid="bot-spaces-permissions-tab">
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h3 className="text-sm font-medium text-foreground">
            {gt("Joined spaces & access boundaries")}
          </h3>
          {spaceLocked ? (
            <button
              type="button"
              onClick={onOpenKeepDialog}
              className="cursor-pointer text-xs font-medium text-primary hover:underline"
            >
              {gt("Keep as permanent to join more spaces…")}
            </button>
          ) : unjoinedSpaces.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className="cursor-pointer text-xs font-medium text-primary hover:underline"
                  />
                }
              >
                {gt("+ Join space…")}
              </MenuTrigger>
              <MenuPopup align="end">
                {unjoinedSpaces.map((space) => (
                  <MenuItem
                    key={space.id}
                    onClick={() => void handleUpsertSpaceMembership(space.id, "member")}
                  >
                    <SilanSpaceSeal space={space} size="xs" />
                    <span className="truncate">{space.title}</span>
                    {space.mounts.length === 0 ? (
                      <span className="ms-auto text-2xs text-muted-foreground">
                        {gt("0 mounts · Research")}
                      </span>
                    ) : null}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>

        {spaceLocked ? (
          <p className="text-xs text-muted-foreground">
            {gt("Temporary bot is scoped to this space. Convert to permanent to join others.")}
          </p>
        ) : null}

        {joinedSpaces.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            {spaces.length === 0 ? gt("No spaces yet.") : gt("Not assigned to any space.")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {joinedSpaces.map((space) => {
              const isLockedBoundSpace = spaceLocked && bot.spaceId === space.spaceId;
              return (
                <div
                  key={space.spaceId}
                  data-silan-bot-perm-card=""
                  data-testid={`bot-space-perm-card-${space.spaceId}`}
                >
                  <SilanSpaceSeal space={space} size="card" />

                  <div className="min-w-48 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{space.title}</span>
                      {space.isPureResearch ? (
                        <span data-silan-bot-mount-pill="">
                          {gt("0 mounts · Pure research space")}
                        </span>
                      ) : (
                        <span data-silan-bot-mount-pill="" data-silan-mono="">
                          {space.mounts.length > 1
                            ? gt("Mount {repo} +{extra}", {
                                repo: space.primaryMountTitle ?? "",
                                extra: space.mounts.length - 1,
                              })
                            : gt("Mount {repo}", { repo: space.primaryMountTitle ?? "" })}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                      {formatSpaceBoundarySubtitle(space, gt)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-46">
                      <Select
                        value={space.role}
                        onValueChange={(nextRole) => {
                          if (
                            nextRole === "lead" ||
                            nextRole === "member" ||
                            nextRole === "reviewer"
                          ) {
                            void handleUpsertSpaceMembership(
                              space.spaceId,
                              nextRole,
                              space.whoCanAssign,
                            );
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={gt("Role in {space}", { space: space.title })}
                        >
                          <SelectValue>
                            {formatBotRoleLabel(space.role, gt, space.isPureResearch)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="lead">{gt("Lead")}</SelectItem>
                          <SelectItem value="member">
                            {space.isPureResearch
                              ? gt("Member (notes & topics)")
                              : gt("Member (can edit files)")}
                          </SelectItem>
                          <SelectItem value="reviewer">
                            {gt("Reviewer (strictly read-only)")}
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                    {space.role === "reviewer" ? (
                      <span className="text-xs text-muted-foreground">
                        {gt("Read-only", { $context: "silan bot space chip role" })}
                      </span>
                    ) : null}

                    <div className="w-42">
                      <Select
                        value={space.whoCanAssign}
                        onValueChange={(nextAuth) => {
                          if (nextAuth === "silanOnly" || nextAuth === "spaceLead") {
                            void handleUpsertSpaceMembership(space.spaceId, space.role, nextAuth);
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={gt("Who may assign in {space}", { space: space.title })}
                        >
                          <SelectValue>
                            {space.whoCanAssign === "spaceLead"
                              ? gt("Space lead may assign")
                              : gt("You & Silan may assign")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="silanOnly">{gt("You & Silan may assign")}</SelectItem>
                          <SelectItem value="spaceLead">{gt("Space lead may assign")}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>

                    {!isLockedBoundSpace ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt("Remove from {space}", { space: space.title })}
                              onClick={() => void handleRemoveSpaceMembership(space.spaceId)}
                            />
                          }
                        >
                          <Trash2Icon className="size-3.5 text-muted-foreground" />
                        </TooltipTrigger>
                        <TooltipPopup side="top">
                          {gt("Remove from {space}", { space: space.title })}
                        </TooltipPopup>
                      </Tooltip>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-foreground">{gt("Runner & auto-pause")}</h3>
          {bot.holds.length > 0 || bot.lifecycle === "paused" ? (
            <Button size="xs" variant="outline" onClick={() => void onResumeBot()}>
              <PlayIcon className="size-3.5" />
              {gt("Resume", { $context: "silan bot delegation" })}
            </Button>
          ) : (
            <Button size="xs" variant="ghost" onClick={() => void onPauseBot()}>
              <PauseIcon className="size-3.5" />
              {gt("Pause", { $context: "silan bot delegation" })}
            </Button>
          )}
        </div>

        <div data-silan-bot-hold-group="">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">
                {gt("Default runner & model")}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {gt("Switch anytime; its identity, joined spaces, and skill note all stay intact.")}
              </p>
            </div>
            <BotRunnerSelect
              value={bot.defaultRunner}
              entries={providerEntries}
              {...(silanModel ? { silanModel } : {})}
              disabled={updatingRunner}
              ariaLabel={gt("Default provider & model")}
              onChange={(nextRunner) => {
                void onUpdateRunner(nextRunner);
              }}
            />
          </div>
          {runnerNotice ? (
            <p
              role="status"
              data-testid="bot-runner-switched-notice"
              className="pb-3 text-xs text-primary"
            >
              {runnerNotice}
            </p>
          ) : null}
          {runnerUnavailableError ? (
            <BotProviderUnavailableAlert notice={runnerUnavailableError} className="pb-3" />
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">
                {gt("Auto-pause on consecutive failures or boundary trips")}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {gt(
                  "Moves this Bot to Paused and alerts you in the sidebar so stuck loops never burn quota.",
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex h-7 items-center gap-1 rounded-lg bg-background px-2 text-xs ring-1 ring-border ring-inset">
                <button
                  type="button"
                  disabled={bot.budgetPolicy.maxConsecutiveFailures <= 1}
                  aria-label={gt("Decrease failure limit")}
                  onClick={() =>
                    void handleSaveBudget(
                      bot.budgetPolicy.maxConsecutiveFailures - 1,
                      bot.budgetPolicy.dailyCostUsdLimit,
                    )
                  }
                  className="cursor-pointer px-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  −
                </button>
                <span data-silan-mono="" className="px-1 text-foreground">
                  {gt("{count} failures", { count: bot.budgetPolicy.maxConsecutiveFailures })}
                </span>
                <button
                  type="button"
                  disabled={bot.budgetPolicy.maxConsecutiveFailures >= 10}
                  aria-label={gt("Increase failure limit")}
                  onClick={() =>
                    void handleSaveBudget(
                      bot.budgetPolicy.maxConsecutiveFailures + 1,
                      bot.budgetPolicy.dailyCostUsdLimit,
                    )
                  }
                  className="cursor-pointer px-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  +
                </button>
              </div>

              <div className="flex w-32 items-center">
                <Input
                  size="sm"
                  type="number"
                  min="1"
                  step="1"
                  value={dailyLimitDraft}
                  aria-label={gt("Daily spend cap (USD)")}
                  placeholder={gt("No USD/day cap")}
                  onChange={(event) => setDailyLimitDraft(event.target.value)}
                  onBlur={() => {
                    const trimmed = dailyLimitDraft.trim();
                    const parsed = trimmed.length === 0 ? undefined : Number(trimmed);
                    if (parsed === undefined || (Number.isFinite(parsed) && parsed > 0)) {
                      void handleSaveBudget(bot.budgetPolicy.maxConsecutiveFailures, parsed);
                    }
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        {errorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {errorMessage}
          </p>
        ) : null}
      </section>
    </div>
  );
}
