import { type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts";
import type {
  SilanBotDecision,
  SilanBotGroup,
  SilanBotGroupId,
  SilanBotHold,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  EllipsisIcon,
  GitBranchIcon,
  NotebookPenIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  ShieldIcon,
  SquareIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { SilanComposerBox } from "../../../components/silan/SilanComposerBox";
import { Button } from "../../../components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../../components/ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../../components/ui/menu";
import { SidebarInset } from "../../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../../components/WorkspacePageHeader";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";
import { cn } from "../../../lib/utils";
import { type deriveProviderInstanceEntries } from "../../../providerInstances";
import { silanEnvironmentSearch } from "../../shell/silanSearch";
import { BotDecisionCard } from "../BotDecisionCard";
import { formatBotActivityShort } from "../BotProposalAndKeepDialogs";
import {
  deriveBotAvatarRingState,
  type BotDetailTab,
  type BotDirectDispatchReadiness,
  type BotPermissionTier,
  type ResolvedBotJoinedSpace,
} from "../botState.logic";
import {
  SilanBotAvatar,
  type BotRunnerUnavailableNotice,
  type SilanModelRunnerOptionConfig,
} from "../SilanBotAvatar";
import { BotPropertyCapsules } from "./BotPropertyCapsules";

function formatHoldHeadline(
  hold: SilanBotHold,
  maxFailures: number,
  gt: (text: string, vars?: Record<string, unknown>) => string,
): string {
  switch (hold.reason) {
    case "manual":
      return gt("You paused delegation");
    case "consecutiveFailures":
      return gt("Auto-paused after {count} consecutive failures", { count: maxFailures });
    case "budgetExceeded":
      return gt("Auto-paused at daily spending limit");
    case "boundaryViolation":
      return gt("Stopped at a permission boundary: waiting for your review");
  }
}

export function resolveAssignmentSpaceAndMount(
  assignment: SilanBotThreadAssignment,
  spaces: ReadonlyArray<SilanSpaceEntry>,
  projectNamesById: ReadonlyMap<ProjectId, string>,
): {
  readonly spaceTitle: string | null;
  readonly mountLabel: string | null;
} {
  const bySpace = assignment.spaceId ? spaces.find((s) => s.id === assignment.spaceId) : undefined;
  const matchedSpace =
    bySpace ?? spaces.find((s) => s.mounts.some((m) => m.projectId === assignment.projectId));
  const matchedMount =
    matchedSpace?.mounts.find(
      (m) =>
        (assignment.mountId !== undefined && m.id === assignment.mountId) ||
        m.projectId === assignment.projectId,
    ) ?? null;

  const mountLabel =
    matchedMount?.label?.trim() ||
    matchedMount?.repoTitle?.trim() ||
    (matchedMount?.workspaceRoot
      ? matchedMount.workspaceRoot.replace(/\/+$/u, "").split("/").at(-1)
      : undefined) ||
    (assignment.projectId !== null ? projectNamesById.get(assignment.projectId) : undefined) ||
    null;

  return {
    spaceTitle: matchedSpace?.title ?? null,
    mountLabel,
  };
}

export function BotRenameDialog({
  initialName,
  initialSummary,
  onOpenChange,
  onSubmit,
}: {
  readonly initialName: string;
  readonly initialSummary: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (nextName: string, nextSummary: string) => Promise<string | null>;
}) {
  const gt = useGT();
  const [nameDraft, setNameDraft] = useState(initialName);
  const [summaryDraft, setSummaryDraft] = useState(initialSummary);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSave = async () => {
    if (saving || nameDraft.trim().length === 0) return;
    setSaving(true);
    setErrorMessage(null);
    const err = await onSubmit(nameDraft, summaryDraft);
    setSaving(false);
    if (err !== null) {
      setErrorMessage(err);
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-110">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt("Rename Bot")}</span>
          </DialogTitle>
          <DialogDescription>
            {gt("Update how this Bot appears in your sidebar, threads, and Groups.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("Name")}</span>
              <Input
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                maxLength={80}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("One-line specialty")}</span>
              <Input
                value={summaryDraft}
                onChange={(event) => setSummaryDraft(event.target.value)}
                maxLength={240}
              />
            </label>
            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={() => onOpenChange(false)}>
            {gt("Cancel")}
          </Button>
          <Button
            variant="default"
            disabled={saving || nameDraft.trim().length === 0}
            onClick={() => void handleSave()}
          >
            {gt("Save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BotRemoveDialog({
  open,
  botName,
  removing,
  errorMessage,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  readonly botName: string;
  readonly removing: boolean;
  readonly errorMessage: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-110">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt('Remove "{name}"?', { name: botName })}</span>
          </DialogTitle>
          <DialogDescription>
            {gt(
              "Removing archives this Bot from your active roster. Its past threads, branches, and skill notes stay intact.",
            )}
          </DialogDescription>
        </DialogHeader>
        {errorMessage ? (
          <DialogPanel>
            <p role="alert" className="text-xs text-destructive">
              {errorMessage}
            </p>
          </DialogPanel>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={removing} onClick={() => onOpenChange(false)}>
            {gt("Cancel")}
          </Button>
          <Button variant="destructive" disabled={removing} onClick={onConfirm}>
            {gt("Remove Bot")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BotDetailTopbar({
  electron,
  environmentId,
  explicitEnvironmentId,
  bot,
  primaryJoinedSpace,
  showUnifiedNotePage,
  isPausedOrHeld,
  onBackToNote,
  onResumeBot,
  onPauseBot,
  onOpenAccessTab,
  onOpenGroupDialog,
  onOpenKeepDialog,
  onOpenRenameDialog,
  onOpenRemoveDialog,
}: {
  readonly electron: boolean;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly bot: SilanBotRosterEntry;
  readonly primaryJoinedSpace: ResolvedBotJoinedSpace | null;
  readonly showUnifiedNotePage: boolean;
  readonly isPausedOrHeld: boolean;
  readonly onBackToNote: () => void;
  readonly onResumeBot: () => Promise<void>;
  readonly onPauseBot: () => Promise<void>;
  readonly onOpenAccessTab: () => void;
  readonly onOpenGroupDialog: () => void;
  readonly onOpenKeepDialog: () => void;
  readonly onOpenRenameDialog: () => void;
  readonly onOpenRemoveDialog: () => void;
}) {
  const gt = useGT();
  return (
    <WorkspacePageHeader electron={electron}>
      <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {primaryJoinedSpace ? (
            <Link
              to="/spaces/$spaceId"
              params={{ spaceId: primaryJoinedSpace.spaceId }}
              search={silanEnvironmentSearch(explicitEnvironmentId)}
              className="truncate hover:text-foreground hover:underline"
            >
              {primaryJoinedSpace.title}
            </Link>
          ) : (
            <Link
              to="/bots"
              search={{ environmentId }}
              className="hover:text-foreground hover:underline"
            >
              {gt("Bot")}
            </Link>
          )}
          <span className="opacity-60">/</span>
          <span className="truncate font-medium text-foreground">{bot.name}</span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!showUnifiedNotePage ? (
            <Button size="xs" variant="ghost-muted" onClick={onBackToNote}>
              <ArrowLeftIcon className="size-3.5" />
              {gt("Back to note")}
            </Button>
          ) : null}
          {bot.lifecycle !== "proposed" ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt("More Bot actions")}
                  />
                }
              >
                <EllipsisIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end">
                {isPausedOrHeld ? (
                  <MenuItem onClick={() => void onResumeBot()}>
                    <PlayIcon className="size-4" />
                    {gt("Resume", { $context: "silan bot delegation" })}
                  </MenuItem>
                ) : (
                  <MenuItem onClick={() => void onPauseBot()}>
                    <PauseIcon className="size-4" />
                    {gt("Pause", { $context: "silan bot delegation" })}
                  </MenuItem>
                )}
                <MenuItem onClick={onOpenAccessTab}>
                  <ShieldIcon className="size-4" />
                  {gt("Spaces & permissions")}
                </MenuItem>
                <MenuItem onClick={onOpenGroupDialog}>
                  <UsersIcon className="size-4" />
                  {gt("Add to Group")}
                </MenuItem>
                {bot.tenancy === "temporary" ? (
                  <MenuItem onClick={onOpenKeepDialog}>
                    <PlusIcon className="size-4" />
                    {gt("Keep as permanent…")}
                  </MenuItem>
                ) : null}
                <MenuItem onClick={onOpenRenameDialog}>
                  <NotebookPenIcon className="size-4" />
                  {gt("Rename…")}
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={onOpenRemoveDialog}>
                  <Trash2Icon className="size-4" />
                  {gt("Remove Bot…")}
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      </div>
    </WorkspacePageHeader>
  );
}

export function BotMasthead({
  environmentId,
  explicitEnvironmentId,
  bot,
  combinedSourcePill,
  providerEntries,
  silanModel,
  updatingRunner,
  updatingGovernance,
  runnerNotice,
  runnerUnavailableError,
  isActivelyRunning,
  isPausedOrHeld,
  joinedSpaces,
  unjoinedSpaces,
  activeGovernanceSpace,
  spaceLocked,
  botDecisions,
  pageError,
  onSelectGovernanceSpace,
  onSelectPermissionTier,
  onUpdateRunner,
  onOpenKeepDialog,
  onRejectProposal,
  onCustomizeProposal,
  onAcceptProposal,
  onStopRunningWork,
  onQuickJoinSpace,
  onOpenAccessTab,
  onResumeBot,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly bot: SilanBotRosterEntry;
  readonly combinedSourcePill: string;
  readonly providerEntries: ReturnType<typeof deriveProviderInstanceEntries>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly updatingRunner: boolean;
  readonly updatingGovernance: boolean;
  readonly runnerNotice: string | null;
  readonly runnerUnavailableError: BotRunnerUnavailableNotice | null;
  readonly isActivelyRunning: boolean;
  readonly isPausedOrHeld: boolean;
  readonly joinedSpaces: ReadonlyArray<ResolvedBotJoinedSpace>;
  readonly unjoinedSpaces: ReadonlyArray<SilanSpaceEntry>;
  readonly activeGovernanceSpace: ResolvedBotJoinedSpace | null;
  readonly spaceLocked: boolean;
  readonly botDecisions: ReadonlyArray<SilanBotDecision>;
  readonly pageError: string | null;
  readonly onSelectGovernanceSpace: (spaceId: SilanSpaceId) => void;
  readonly onSelectPermissionTier: (tier: BotPermissionTier) => Promise<void>;
  readonly onUpdateRunner: (runner: SilanBotRunner) => Promise<void>;
  readonly onOpenKeepDialog: () => void;
  readonly onRejectProposal: () => Promise<void>;
  readonly onCustomizeProposal: () => void;
  readonly onAcceptProposal: () => Promise<void>;
  readonly onStopRunningWork: () => Promise<void>;
  readonly onQuickJoinSpace: (spaceId: SilanSpaceId) => Promise<void>;
  readonly onOpenAccessTab: () => void;
  readonly onResumeBot: () => Promise<void>;
}) {
  const gt = useGT();
  return (
    <header className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <SilanBotAvatar
            seed={bot.avatar.seed}
            state={deriveBotAvatarRingState(bot)}
            size={36}
            alt={bot.name}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 data-silan-bot-name="" className="text-foreground">
                {bot.name}
              </h1>
              <span data-silan-bot-src-pill="">{combinedSourcePill}</span>
              <span
                className={cn(
                  "text-xs",
                  isActivelyRunning || bot.activity.state === "needsYou"
                    ? "font-medium text-primary"
                    : "font-normal text-muted-foreground",
                )}
              >
                {formatBotActivityShort(bot, gt)}
              </span>
              {bot.tenancy === "temporary" && bot.lifecycle !== "proposed" ? (
                <button
                  type="button"
                  onClick={onOpenKeepDialog}
                  className="cursor-pointer rounded-md bg-silan-mist px-2 py-0.5 text-xs font-medium text-primary outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {gt("Keep as permanent…")}
                </button>
              ) : null}
            </div>

            <p className="text-sm leading-6 font-normal text-muted-foreground">{bot.summary}</p>
          </div>
        </div>

        {bot.lifecycle === "proposed" ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => void onRejectProposal()}>
              {gt("Dismiss", { $context: "silan bot proposal dismiss" })}
            </Button>
            <Button size="sm" variant="secondary" onClick={onCustomizeProposal}>
              {gt("Customize…")}
            </Button>
            <Button size="sm" variant="default" onClick={() => void onAcceptProposal()}>
              {gt("Create & enable")}
            </Button>
          </div>
        ) : isActivelyRunning ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => void onStopRunningWork()}>
              <SquareIcon className="size-3.5" />
              {gt("Stop", { $context: "silan stop action" })}
            </Button>
          </div>
        ) : null}
      </div>

      <BotPropertyCapsules
        explicitEnvironmentId={explicitEnvironmentId}
        bot={bot}
        providerEntries={providerEntries}
        {...(silanModel ? { silanModel } : {})}
        updatingRunner={updatingRunner}
        updatingGovernance={updatingGovernance}
        runnerNotice={runnerNotice}
        runnerUnavailableError={runnerUnavailableError}
        joinedSpaces={joinedSpaces}
        unjoinedSpaces={unjoinedSpaces}
        activeGovernanceSpace={activeGovernanceSpace}
        spaceLocked={spaceLocked}
        onSelectGovernanceSpace={onSelectGovernanceSpace}
        onSelectPermissionTier={onSelectPermissionTier}
        onUpdateRunner={onUpdateRunner}
        onQuickJoinSpace={onQuickJoinSpace}
        onOpenKeepDialog={onOpenKeepDialog}
        onOpenAccessTab={onOpenAccessTab}
      />

      {isPausedOrHeld ? (
        <div
          role="status"
          data-testid="bot-hold-banner"
          data-silan-bot-mist=""
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3"
        >
          <div className="space-y-0.5">
            <div className="text-xs font-medium text-foreground">
              {bot.holds[0]
                ? formatHoldHeadline(bot.holds[0], bot.budgetPolicy.maxConsecutiveFailures, gt)
                : gt("Paused", { $context: "silan status label" })}
            </div>
            {bot.holds[0]?.detail ? (
              <p className="text-xs text-muted-foreground">{bot.holds[0].detail}</p>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {bot.holds[0]?.reason === "budgetExceeded" ? (
              <Button size="xs" variant="ghost" onClick={onOpenAccessTab}>
                {gt("Raise limit")}
              </Button>
            ) : null}
            {bot.holds[0]?.reason === "boundaryViolation" ? (
              <Button size="xs" variant="ghost" onClick={onOpenAccessTab}>
                {gt("Check permissions")}
              </Button>
            ) : null}
            <Button size="xs" variant="secondary" onClick={() => void onResumeBot()}>
              {gt("Resume", { $context: "silan bot delegation" })}
            </Button>
          </div>
        </div>
      ) : null}

      {botDecisions.map((decision) => (
        <BotDecisionCard
          key={decision.id}
          environmentId={environmentId}
          botName={bot.name}
          decision={decision}
        />
      ))}

      {pageError ? (
        <p role="alert" className="text-xs text-destructive">
          {pageError}
        </p>
      ) : null}
    </header>
  );
}

export function BotTasksTab({
  environmentId,
  activeAssignments,
  recentAssignments,
  shellsByThreadId,
  groupsById,
  spaces,
  projectNamesById,
}: {
  readonly environmentId: EnvironmentId;
  readonly activeAssignments: ReadonlyArray<SilanBotThreadAssignment>;
  readonly recentAssignments: ReadonlyArray<SilanBotThreadAssignment>;
  readonly shellsByThreadId: ReadonlyMap<
    ThreadId,
    { readonly title?: string | null; readonly branch?: string | null }
  >;
  readonly groupsById: ReadonlyMap<SilanBotGroupId, SilanBotGroup>;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly projectNamesById: ReadonlyMap<ProjectId, string>;
}) {
  const gt = useGT();

  const renderAssignmentRow = (assignment: SilanBotThreadAssignment, done: boolean) => {
    const shell = shellsByThreadId.get(assignment.threadId);
    const group = assignment.groupId ? groupsById.get(assignment.groupId) : undefined;
    const meta = resolveAssignmentSpaceAndMount(assignment, spaces, projectNamesById);
    const roleAttr =
      assignment.roleInTask === "lead" ? "lead" : assignment.roleInTask === "reviewer" ? "ro" : "";
    const roleText =
      assignment.roleInTask === "lead"
        ? gt("Lead")
        : assignment.roleInTask === "reviewer"
          ? gt("Review")
          : gt("Helping");
    return (
      <div key={assignment.threadId} data-silan-bot-work-row={done ? "done" : ""}>
        <span data-silan-bot-role-tag={roleAttr}>{roleText}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-foreground">
            {shell?.title ?? assignment.headline ?? assignment.threadId}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {meta.spaceTitle ? <span>{meta.spaceTitle}</span> : null}
            {meta.mountLabel ? (
              <>
                {meta.spaceTitle ? <span>·</span> : null}
                <span>
                  {gt("Mount")} <span data-silan-mono="">{meta.mountLabel}</span>
                </span>
              </>
            ) : null}
            {shell?.branch ? (
              <>
                <span>·</span>
                <span data-silan-mono="" className="inline-flex items-center gap-1">
                  <GitBranchIcon className="size-3" />
                  {shell.branch}
                </span>
              </>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-3">
          {group ? (
            <Link
              to="/groups/$groupId"
              params={{ groupId: group.id }}
              search={{ environmentId }}
              className={
                done
                  ? "text-xs text-muted-foreground hover:text-foreground hover:underline"
                  : "text-xs font-medium text-primary hover:underline"
              }
            >
              {gt("Open Group")}
            </Link>
          ) : null}
          {assignment.conversationId ? (
            <Link
              to="/silan"
              search={{ environmentId, conversationId: assignment.conversationId }}
              className={
                done
                  ? "inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  : "inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
              }
            >
              {gt("Open topic")}
              <ArrowUpRightIcon className="size-3" />
            </Link>
          ) : !group && assignment.spaceId ? (
            <Link
              to="/spaces/$spaceId"
              params={{ spaceId: assignment.spaceId }}
              search={{ environmentId }}
              className={
                done
                  ? "inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  : "inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
              }
            >
              {gt("Open space")}
              <ArrowUpRightIcon className="size-3" />
            </Link>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-1">
        <h2 className="border-b border-border/70 pb-1.5 text-xs font-medium text-muted-foreground tabular-nums">
          {gt("Running now · {count}", { count: activeAssignments.length })}
        </h2>
        {activeAssignments.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">{gt("Nothing running right now.")}</p>
        ) : (
          activeAssignments.map((assignment) => renderAssignmentRow(assignment, false))
        )}
      </section>

      <section className="flex flex-col gap-1">
        <h2 className="border-b border-border/70 pb-1.5 text-xs font-medium text-muted-foreground tabular-nums">
          {gt("Recently finished · {count}", { count: recentAssignments.length })}
        </h2>
        {recentAssignments.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">{gt("No completed tasks yet.")}</p>
        ) : (
          recentAssignments.map((assignment) => renderAssignmentRow(assignment, true))
        )}
      </section>
    </div>
  );
}

export function BotPageStatusShell({
  electron,
  heading,
  message,
  action,
}: {
  readonly electron: boolean;
  readonly heading: string;
  readonly message: string;
  readonly action?: React.ReactNode;
}) {
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={electron}>
        <h1 data-silan-display="" className="text-sm font-medium">
          {heading}
        </h1>
      </WorkspacePageHeader>
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>{message}</EmptyTitle>
        </EmptyHeader>
        {action}
      </Empty>
    </SidebarInset>
  );
}

export function BotDirectComposerFooter({
  explicitEnvironmentId,
  botName,
  dispatchReadiness,
  isPausedOrHeld,
  composerRef,
  composerText,
  composerError,
  sending,
  onChangeComposerText,
  onSubmit,
  onSelectTab,
}: {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly botName: string;
  readonly dispatchReadiness: BotDirectDispatchReadiness;
  readonly isPausedOrHeld: boolean;
  readonly composerRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly composerText: string;
  readonly composerError: string | null;
  readonly sending: boolean;
  readonly onChangeComposerText: (next: string) => void;
  readonly onSubmit: () => void;
  readonly onSelectTab: (tab: BotDetailTab) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  return (
    <div className="shrink-0 bg-background px-5 pt-2 pb-4 sm:px-10 sm:pb-6 lg:px-14">
      <div data-silan-bot-lane="" className="mx-auto w-full max-w-160">
        {dispatchReadiness.kind === "needsMount" ? (
          <div
            data-silan-bot-mist=""
            data-testid="bot-direct-dispatch-guidance"
            className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-3 py-1.5 text-xs text-muted-foreground"
          >
            <span>
              {gt('"{space}" has no repository mount · chatting in lightweight read-only mode.', {
                space: dispatchReadiness.spaceTitle,
              })}
            </span>
            <button
              type="button"
              onClick={() =>
                void navigate({
                  to: "/spaces/$spaceId",
                  params: { spaceId: dispatchReadiness.spaceId },
                  search: {
                    ...silanEnvironmentSearch(explicitEnvironmentId),
                    dialog: "mount",
                  },
                })
              }
              className="cursor-pointer font-medium text-primary hover:underline"
            >
              {gt("Add mount")}
            </button>
          </div>
        ) : dispatchReadiness.kind === "needsSpace" ? (
          <div
            data-silan-bot-mist=""
            data-testid="bot-direct-dispatch-guidance"
            className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-3 py-1.5 text-xs text-muted-foreground"
          >
            <span>
              {gt('"{name}" has no mounted space yet · chatting in lightweight read-only mode.', {
                name: botName,
              })}
            </span>
            <button
              type="button"
              onClick={() => onSelectTab("access")}
              className="cursor-pointer font-medium text-primary hover:underline"
            >
              {gt("Spaces & permissions")}
            </button>
          </div>
        ) : null}

        {composerError ? (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {composerError}
          </p>
        ) : null}

        <SilanComposerBox
          textareaRef={composerRef}
          disabled={isPausedOrHeld}
          value={composerText}
          onChange={onChangeComposerText}
          onSubmit={onSubmit}
          placeholder={
            isPausedOrHeld
              ? gt("Resume delegation before assigning new tasks…")
              : gt("Send a task or message to {name}…", {
                  name: botName,
                })
          }
          ariaLabel={gt("Send a task or message to {name}…", {
            name: botName,
          })}
          submitLabel={gt("Send to Bot")}
          busy={sending}
          sendDisabled={sending || isPausedOrHeld || composerText.trim().length === 0}
        />
      </div>
    </div>
  );
}
