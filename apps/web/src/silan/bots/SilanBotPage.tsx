import { useAtomValue } from "@effect/atom-react";
import { type ProjectId, type ThreadId } from "@t3tools/contracts";
import {
  silanBotRunnerEqual,
  type SilanBotMembershipPatch,
  type SilanBotRunner,
  type SilanBotSpaceMembershipPatch,
  type SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset, useSidebarInsetBackground } from "../../components/ui/sidebar";
import { isElectron } from "../../env";
import { randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { CreateBotDialog, KeepTemporaryBotDialog, formatBotSourceBadge } from "./BotFlows";
import {
  extractBotCommandErrorMessage,
  isBotProviderUnavailableFailure,
  silanBots,
  useSilanBotWorkspace,
} from "./botOperations";
import {
  botPermissionTierToGovernancePatch,
  clearBotDetailDialogSearch,
  isTemporaryBotSpaceLocked,
  resolveBotDetailDialogState,
  resolveBotDirectDispatchReadiness,
  resolveBotJoinedSpaces,
  resolveBotLaunchTarget,
  shouldUseLightDirectBotChat,
  type BotDetailDialog,
  type BotDetailSearch,
  type BotDetailTab,
  type BotPermissionTier,
} from "./botState.logic";
import {
  BotDetailTopbar,
  BotDirectComposerFooter,
  BotMasthead,
  BotPageStatusShell,
  BotRemoveDialog,
  BotRenameDialog,
  BotTasksTab,
  resolveAssignmentSpaceAndMount,
} from "./detail/BotDetailSections";
import {
  BotDirectChatTab,
  BotDirectThreadMessagesView,
  buildBotAssignmentTurnItems,
  NEW_THREAD_SENTINEL,
} from "./detail/BotDirectChatTab";
import { BotSkillsAndNotesTab } from "./detail/BotSkillsAndNotesTab";
import { BotSpacesAndPermissionsTab } from "./detail/BotSpacesAndPermissionsTab";
import { BotLightDirectMessagesView, useBotLightDirectChat } from "./detail/useBotLightDirectChat";
import {
  describeBotRunnerUnavailable,
  formatBotRunnerLabel,
  type BotRunnerUnavailableNotice,
} from "./SilanBotAvatar";
import { CreateGroupDialog } from "./SilanGroupPage";

const emptyProvidersAtom = Atom.make<ReadonlyArray<never>>([]);
const emptyServerConfigAtom = Atom.make<null>(null);
const noCapabilityAtom = Atom.make(false);

export function SilanBotPage({
  botId,
  search,
}: {
  readonly botId: string;
  readonly search: BotDetailSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;
  const spacesSupported = useAtomValue(
    environmentId !== null && typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(environmentId)
      : noCapabilityAtom,
  );
  const mountableProjectsQuery = useEnvironmentQuery(
    environmentId !== null && spacesSupported && typeof silan.mountableProjectsAtom === "function"
      ? silan.mountableProjectsAtom(environmentId, null)
      : null,
  );
  const mountableProjects = mountableProjectsQuery.data?.projects ?? [];
  const rawProviders = useAtomValue(
    environmentId === null ? emptyProvidersAtom : providersIgnoringCheckedAtAtom(environmentId),
  );
  const serverConfig = useAtomValue(
    environmentId === null
      ? emptyServerConfigAtom
      : serverEnvironment.configValueAtom(environmentId),
  );
  const savedSilanModelName = serverConfig?.settings.silanModel?.model?.trim() || undefined;
  const silanModelConfig = {
    ready: Boolean(savedSilanModelName),
    modelLabel: savedSilanModelName,
    providerLabel: gt("Silan model (no CLI needed)"),
  };
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const resolvedBot = workspace.roster?.bots.find((candidate) => candidate.id === botId) ?? null;

  const activeTab: BotDetailTab = search.tab ?? "chat";
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>("");
  const [preferredSpaceId, setPreferredSpaceId] = useState<SilanSpaceId | null>(null);
  const [governanceSpaceId, setGovernanceSpaceId] = useState<SilanSpaceId | null>(null);
  const [updatingGovernance, setUpdatingGovernance] = useState<boolean>(false);
  const [composerText, setComposerText] = useState<string>("");
  const [composerError, setComposerError] = useState<string | null>(null);
  const [sending, setSending] = useState<boolean>(false);
  const [updatingRunner, setUpdatingRunner] = useState<boolean>(false);
  const [runnerNotice, setRunnerNotice] = useState<string | null>(null);
  const [runnerUnavailableError, setRunnerUnavailableError] =
    useState<BotRunnerUnavailableNotice | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [groupDialogOpen, setGroupDialogOpen] = useState<boolean>(false);
  const [localDialog, setLocalDialog] = useState<BotDetailDialog | null>(null);
  const [removeDialogOpen, setRemoveDialogOpen] = useState<boolean>(false);
  const [removingBot, setRemovingBot] = useState<boolean>(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [customizeProposalOpen, setCustomizeProposalOpen] = useState<boolean>(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const preLaunchTarget = resolvedBot
    ? resolveBotLaunchTarget({
        bot: resolvedBot,
        spaces,
        preferredSpaceId,
        fallbackProjectId: mountableProjects[0]?.projectId ?? null,
      })
    : ({ kind: "none" } as const);
  const preDirectAssignments = resolvedBot
    ? (workspace.roster?.threadAssignments ?? [])
        .filter((a) => a.botId === resolvedBot.id && a.groupId === null)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    : [];
  const preDefaultDirectKey = preDirectAssignments[0]?.threadId ?? NEW_THREAD_SENTINEL;
  const preEffectiveKey =
    selectedThreadKey &&
    (selectedThreadKey === NEW_THREAD_SENTINEL ||
      preDirectAssignments.some((a) => a.threadId === selectedThreadKey))
      ? selectedThreadKey
      : preDefaultDirectKey;
  const preHasActiveDirect =
    preEffectiveKey !== NEW_THREAD_SENTINEL &&
    preDirectAssignments.some((a) => a.threadId === preEffectiveKey);
  const lightDirectEnabled =
    resolvedBot !== null &&
    shouldUseLightDirectBotChat({
      botRunnerKind: resolvedBot.defaultRunner.kind,
      hasActiveDirectAssignment: preHasActiveDirect,
      launchTarget: preLaunchTarget,
    });
  const lightChat = useBotLightDirectChat({
    environmentId,
    bot: resolvedBot,
    enabled: lightDirectEnabled,
  });

  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const setSpaceGovernance = useAtomCommand(silanBots.setSpaceGovernance, {
    reportFailure: false,
  });
  const launchBotThread = useAtomCommand(silanBots.launchBotThread, { reportFailure: false });
  const stopBot = useAtomCommand(silanBots.stopBot, { reportFailure: false });

  // Kept alive behind Settings: URL-driven dialogs must not portal over it.
  const { background } = useSidebarInsetBackground();
  const activeDialog = background ? null : resolveBotDetailDialogState(search, localDialog);
  const keepDialogOpen = activeDialog === "keep";
  const renameDialogOpen = activeDialog === "rename";

  const handleDetailDialogOpenChange = (target: BotDetailDialog, nextOpen: boolean) => {
    setLocalDialog((prev) => (nextOpen ? target : prev === target ? null : prev));
    if (!nextOpen && search.dialog === target) {
      void navigate({
        to: "/bots/$botId",
        params: { botId },
        search: clearBotDetailDialogSearch(search),
        replace: true,
      });
    }
  };

  if (selection.status === "select-environment" || environmentId === null) {
    return (
      <BotPageStatusShell
        electron={isElectron}
        heading={gt("Bot")}
        message={
          selection.status === "select-environment"
            ? gt("Choose a connected computer for Silan.")
            : selection.status === "loading"
              ? gt("Connecting to Silan…")
              : gt("No computer connected", { $context: "silan unconnected capsule" })
        }
      />
    );
  }

  const roster = workspace.roster;
  const bot = roster?.bots.find((candidate) => candidate.id === botId) ?? null;

  if (workspace.isPending && bot === null) {
    return (
      <BotPageStatusShell
        electron={isElectron}
        heading={gt("Loading Bot…")}
        message={gt("Loading Bot…")}
      />
    );
  }

  if (!bot) {
    return (
      <BotPageStatusShell
        electron={isElectron}
        heading={gt("Bot not found")}
        message={gt("This Bot could not be found or has been archived.")}
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/bots", search: { environmentId } })}
          >
            {gt("Back to Bots")}
          </Button>
        }
      />
    );
  }

  const categories = roster?.categories ?? [];
  const groupsById = new Map((roster?.groups ?? []).map((item) => [item.id, item] as const));
  const projectNamesById = new Map<ProjectId, string>();
  const projectRootsById = new Map<ProjectId, string>();
  const projectBranchesById = new Map<ProjectId, string | null>();
  for (const space of spaces) {
    for (const mount of space.mounts) {
      if (!projectNamesById.has(mount.projectId))
        projectNamesById.set(
          mount.projectId,
          mount.label ?? mount.repoTitle ?? mount.workspaceRoot ?? String(mount.projectId),
        );
      if (mount.workspaceRoot !== null && !projectRootsById.has(mount.projectId))
        projectRootsById.set(mount.projectId, mount.workspaceRoot);
      if (!projectBranchesById.has(mount.projectId))
        projectBranchesById.set(
          mount.projectId,
          mount.currentBranch ?? mount.defaultBranch ?? null,
        );
    }
  }
  for (const project of mountableProjects) {
    if (!projectNamesById.has(project.projectId))
      projectNamesById.set(project.projectId, project.title);
    if (!projectRootsById.has(project.projectId))
      projectRootsById.set(project.projectId, project.workspaceRoot);
  }

  const joinedSpaces = resolveBotJoinedSpaces(bot, spaces);
  const joinedSpaceIds = new Set(joinedSpaces.map((s) => s.spaceId));
  const unjoinedSpaces = spaces.filter((s) => !joinedSpaceIds.has(s.id));
  const spaceLocked = isTemporaryBotSpaceLocked(bot);
  const mountedJoinedSpaces = joinedSpaces.filter((s) => !s.isPureResearch);

  const launchTarget = resolveBotLaunchTarget({
    bot,
    spaces,
    preferredSpaceId,
    fallbackProjectId: mountableProjects[0]?.projectId ?? null,
  });

  const botAssignments: ReadonlyArray<SilanBotThreadAssignment> = (roster?.threadAssignments ?? [])
    .filter((assignment) => assignment.botId === bot.id)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  const shellsByThreadId = new Map<
    ThreadId,
    { readonly title?: string | null; readonly branch?: string | null }
  >(
    botAssignments.map((assignment) => [
      assignment.threadId,
      {
        title: assignment.headline,
        branch: assignment.projectId
          ? (projectBranchesById.get(assignment.projectId) ?? null)
          : null,
      },
    ]),
  );

  const directAssignments = botAssignments.filter((assignment) => assignment.groupId === null);
  const activeAssignments = botAssignments.filter(
    (assignment) =>
      (bot.activity.state === "thinking" ||
        bot.activity.state === "working" ||
        bot.activity.state === "needsYou") &&
      bot.activity.threadId === assignment.threadId,
  );
  const recentAssignments = botAssignments.filter(
    (assignment) => !activeAssignments.some((active) => active.threadId === assignment.threadId),
  );

  const botDecisions = (roster?.pendingDecisions ?? []).filter(
    (decision) => decision.botId === bot.id && decision.verdict === "pendingUser",
  );

  const defaultDirectThreadId = directAssignments[0]?.threadId ?? NEW_THREAD_SENTINEL;
  const effectiveThreadKey =
    selectedThreadKey &&
    (selectedThreadKey === NEW_THREAD_SENTINEL ||
      directAssignments.some((a) => a.threadId === selectedThreadKey))
      ? selectedThreadKey
      : defaultDirectThreadId;

  const activeDirectAssignment =
    effectiveThreadKey === NEW_THREAD_SENTINEL
      ? null
      : (directAssignments.find((a) => a.threadId === effectiveThreadKey) ?? null);

  const dispatchReadiness = resolveBotDirectDispatchReadiness({
    hasActiveDirectAssignment: activeDirectAssignment !== null,
    launchTarget,
    botRunnerKind: bot.defaultRunner.kind,
  });

  const setTab = (nextTab: BotDetailTab) => {
    void navigate({
      to: "/bots/$botId",
      params: { botId: bot.id },
      search: { environmentId, tab: nextTab },
      replace: true,
    });
  };

  const activeGovernanceSpace =
    joinedSpaces.find((s) => s.spaceId === governanceSpaceId) ??
    joinedSpaces.find((s) => s.spaceId === preferredSpaceId) ??
    joinedSpaces[0] ??
    null;

  const handleQuickJoinSpace = async (spaceId: SilanSpaceId) => {
    setPageError(null);
    const res = await setSpaceGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        spaceId,
        memberships: [
          {
            operation: "upsert",
            botId: bot.id,
            role: "member",
            access: "workspaceWrite",
            maxHelpers: 0,
          },
        ],
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleSelectPermissionTier = async (tier: BotPermissionTier) => {
    if (updatingGovernance) return;
    const targetSpaceId =
      activeGovernanceSpace?.spaceId ?? (!spaceLocked ? (unjoinedSpaces[0]?.id ?? null) : null);
    if (!targetSpaceId) return;
    const patch = botPermissionTierToGovernancePatch(tier);
    if (
      activeGovernanceSpace &&
      activeGovernanceSpace.spaceId === targetSpaceId &&
      activeGovernanceSpace.role === patch.role &&
      activeGovernanceSpace.access === patch.access &&
      activeGovernanceSpace.maxHelpers === patch.maxHelpers
    ) {
      return;
    }
    setUpdatingGovernance(true);
    setPageError(null);
    const res = await setSpaceGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        spaceId: targetSpaceId,
        memberships: [
          {
            operation: "upsert",
            botId: bot.id,
            role: patch.role,
            access: patch.access,
            maxHelpers: patch.maxHelpers,
            ...(activeGovernanceSpace?.spaceId === targetSpaceId
              ? { whoCanAssign: activeGovernanceSpace.whoCanAssign }
              : {}),
          },
        ],
      },
    });
    setUpdatingGovernance(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleUpdateRunner = async (nextRunner: SilanBotRunner) => {
    if (updatingRunner) return;
    if (silanBotRunnerEqual(nextRunner, bot.defaultRunner)) {
      return;
    }
    setUpdatingRunner(true);
    setPageError(null);
    setRunnerNotice(null);
    setRunnerUnavailableError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          defaultRunner: nextRunner,
        },
      },
    });
    setUpdatingRunner(false);
    if (isBotProviderUnavailableFailure(res)) {
      setRunnerUnavailableError(describeBotRunnerUnavailable(nextRunner, providerEntries, gt));
      return;
    }
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setPageError(err);
      return;
    }
    const { fullLabel } = formatBotRunnerLabel(nextRunner, providerEntries);
    setRunnerNotice(
      gt("Switched to {runner}. Running tasks will finish this turn before switching.", {
        runner: fullLabel,
      }),
    );
  };

  const runBotLifecycleAction = async (
    action: "pause" | "resume" | "rejectProposal" | "archive",
  ): Promise<string | null> => {
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: { action, botId: bot.id, expectedRevision: bot.revision },
      },
    });
    return extractBotCommandErrorMessage(res, gt);
  };

  const handlePauseBot = async () => {
    setPageError(null);
    const err = await runBotLifecycleAction("pause");
    if (err !== null) setPageError(err);
  };

  const handleResumeBot = async () => {
    setPageError(null);
    const err = await runBotLifecycleAction("resume");
    if (err !== null) setPageError(err);
  };

  const handleStopRunningWork = async () => {
    setPageError(null);
    if (lightChat.isLightBot && lightChat.activeRun) {
      await lightChat.stopActiveRun();
      return;
    }
    const res = await stopBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        botId: bot.id,
        hold: false,
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleAcceptProposal = async () => {
    setPageError(null);
    const spacePatches: ReadonlyArray<SilanBotSpaceMembershipPatch> = (
      bot.proposal?.suggestedSpaceMemberships ?? []
    ).map((m) => ({
      spaceId: m.spaceId,
      role: m.role,
      access: m.access,
      maxHelpers: m.maxHelpers,
    }));
    const legacyPatches: ReadonlyArray<SilanBotMembershipPatch> = (
      bot.proposal?.suggestedMemberships ?? []
    ).map((m) => ({
      projectId: m.projectId,
      role: m.role,
      access: m.access,
      maxHelpers: m.maxHelpers,
    }));
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "acceptProposal",
          botId: bot.id,
          expectedRevision: bot.revision,
          ...(spacePatches.length > 0 ? { spaceMemberships: spacePatches } : {}),
          ...(spacePatches.length === 0 && legacyPatches.length > 0
            ? { memberships: legacyPatches }
            : {}),
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleRejectProposal = async () => {
    setPageError(null);
    const err = await runBotLifecycleAction("rejectProposal");
    if (err !== null) {
      setPageError(err);
      return;
    }
    void navigate({ to: "/bots", search: { environmentId } });
  };

  const handleRenameSubmit = async (
    nextName: string,
    nextSummary: string,
  ): Promise<string | null> => {
    if (nextName.trim().length === 0) return null;
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          name: nextName.trim(),
          ...(nextSummary.trim().length > 0 ? { summary: nextSummary.trim() } : {}),
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      return err;
    }
    handleDetailDialogOpenChange("rename", false);
    return null;
  };

  const handleArchiveBot = async () => {
    if (removingBot) return;
    setRemovingBot(true);
    setRemoveError(null);
    const err = await runBotLifecycleAction("archive");
    setRemovingBot(false);
    if (err !== null) {
      setRemoveError(err);
      return;
    }
    setRemoveDialogOpen(false);
    void navigate({ to: "/bots", search: { environmentId } });
  };

  const handleSendDirectMessage = async () => {
    const trimmed = composerText.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setComposerError(null);

    if (lightChat.isLightBot) {
      const err = await lightChat.sendMessage(trimmed);
      setSending(false);
      if (err !== null) {
        setComposerError(err);
        return;
      }
      setComposerText("");
      return;
    }

    if (activeDirectAssignment) {
      if (!activeDirectAssignment.projectId) {
        const err = await lightChat.sendMessage(trimmed);
        setSending(false);
        if (err !== null) {
          setComposerError(err);
          return;
        }
        setComposerText("");
        return;
      }
      const followUpRes = await launchBotThread({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          botId: bot.id,
          ...(activeDirectAssignment.spaceId ? { spaceId: activeDirectAssignment.spaceId } : {}),
          ...(activeDirectAssignment.mountId ? { mountId: activeDirectAssignment.mountId } : {}),
          projectId: activeDirectAssignment.projectId,
          roleInTask: activeDirectAssignment.roleInTask,
          title: trimmed.slice(0, 72),
          initialMessage: trimmed,
        },
      });
      setSending(false);
      const err = extractBotCommandErrorMessage(followUpRes, gt);
      if (err !== null) {
        setComposerError(err);
        return;
      }
      if (AsyncResult.isSuccess(followUpRes)) {
        setSelectedThreadKey(followUpRes.value.threadId);
      }
      setComposerText("");
      return;
    }

    if (launchTarget.kind === "pureResearchOnly" || launchTarget.kind === "none") {
      const err = await lightChat.sendMessage(trimmed);
      setSending(false);
      if (err !== null) {
        setComposerError(err);
        return;
      }
      setComposerText("");
      return;
    }

    const res = await launchBotThread({
      environmentId,
      input:
        launchTarget.kind === "spaceMount"
          ? {
              commandId: SilanCommandId.make(randomUUID()),
              botId: bot.id,
              spaceId: launchTarget.spaceId,
              mountId: launchTarget.mountId,
              projectId: launchTarget.projectId,
              title: trimmed.slice(0, 72),
              initialMessage: trimmed,
              ...(launchTarget.alreadyMember ? {} : { autoJoinRole: "member" }),
            }
          : {
              commandId: SilanCommandId.make(randomUUID()),
              botId: bot.id,
              projectId: launchTarget.projectId,
              title: trimmed.slice(0, 72),
              initialMessage: trimmed,
              autoJoinRole: "member",
            },
    });
    setSending(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setComposerError(err);
      return;
    }
    if (AsyncResult.isSuccess(res)) {
      setSelectedThreadKey(res.value.threadId);
    }
    setComposerText("");
  };

  const categoryName = categories.find((c) => c.id === bot.categoryId)?.name ?? null;
  const sourceBadge = formatBotSourceBadge(bot, gt);
  const combinedSourcePill = categoryName ? `${sourceBadge} · ${categoryName}` : sourceBadge;
  const isPausedOrHeld = bot.holds.length > 0 || bot.lifecycle === "paused";
  const isActivelyRunning = bot.activity.state === "thinking" || bot.activity.state === "working";
  const showUnifiedNotePage = activeTab === "chat" || activeTab === "skills";
  const primaryJoinedSpace = joinedSpaces[0] ?? null;

  const activeDirectSpaceMeta = activeDirectAssignment
    ? resolveAssignmentSpaceAndMount(activeDirectAssignment, spaces, projectNamesById)
    : null;

  return (
    <SidebarInset
      role="main"
      data-testid="silan-bot-profile-page"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <BotDetailTopbar
        electron={isElectron}
        environmentId={environmentId}
        explicitEnvironmentId={search.environmentId}
        bot={bot}
        primaryJoinedSpace={primaryJoinedSpace}
        showUnifiedNotePage={showUnifiedNotePage}
        isPausedOrHeld={isPausedOrHeld}
        onBackToNote={() => setTab("chat")}
        onResumeBot={handleResumeBot}
        onPauseBot={handlePauseBot}
        onOpenAccessTab={() => setTab("access")}
        onOpenGroupDialog={() => setGroupDialogOpen(true)}
        onOpenKeepDialog={() => handleDetailDialogOpenChange("keep", true)}
        onOpenRenameDialog={() => handleDetailDialogOpenChange("rename", true)}
        onOpenRemoveDialog={() => setRemoveDialogOpen(true)}
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-5 pt-5 pb-8 sm:px-10 sm:pt-7 lg:px-14">
            <div data-silan-bot-lane="" className="mx-auto flex w-full max-w-160 flex-col gap-7">
              <BotMasthead
                environmentId={environmentId}
                explicitEnvironmentId={search.environmentId}
                bot={bot}
                combinedSourcePill={combinedSourcePill}
                providerEntries={providerEntries}
                silanModel={silanModelConfig}
                updatingRunner={updatingRunner}
                updatingGovernance={updatingGovernance}
                runnerNotice={runnerNotice}
                runnerUnavailableError={runnerUnavailableError}
                isActivelyRunning={isActivelyRunning || lightChat.activeRun !== null}
                isPausedOrHeld={isPausedOrHeld}
                joinedSpaces={joinedSpaces}
                unjoinedSpaces={unjoinedSpaces}
                activeGovernanceSpace={activeGovernanceSpace}
                spaceLocked={spaceLocked}
                botDecisions={botDecisions}
                pageError={pageError}
                onSelectGovernanceSpace={setGovernanceSpaceId}
                onSelectPermissionTier={handleSelectPermissionTier}
                onUpdateRunner={handleUpdateRunner}
                onOpenKeepDialog={() => handleDetailDialogOpenChange("keep", true)}
                onRejectProposal={handleRejectProposal}
                onCustomizeProposal={() => setCustomizeProposalOpen(true)}
                onAcceptProposal={handleAcceptProposal}
                onStopRunningWork={handleStopRunningWork}
                onQuickJoinSpace={handleQuickJoinSpace}
                onOpenAccessTab={() => setTab("access")}
                onResumeBot={handleResumeBot}
              />

              {activeTab === "tasks" ? (
                <BotTasksTab
                  environmentId={environmentId}
                  activeAssignments={activeAssignments}
                  recentAssignments={recentAssignments}
                  shellsByThreadId={shellsByThreadId}
                  groupsById={groupsById}
                  spaces={spaces}
                  projectNamesById={projectNamesById}
                />
              ) : activeTab === "access" ? (
                <BotSpacesAndPermissionsTab
                  environmentId={environmentId}
                  bot={bot}
                  spaces={spaces}
                  joinedSpaces={joinedSpaces}
                  providerEntries={providerEntries}
                  silanModel={silanModelConfig}
                  updatingRunner={updatingRunner}
                  runnerNotice={runnerNotice}
                  runnerUnavailableError={runnerUnavailableError}
                  onUpdateRunner={handleUpdateRunner}
                  onResumeBot={handleResumeBot}
                  onPauseBot={handlePauseBot}
                  onOpenKeepDialog={() => handleDetailDialogOpenChange("keep", true)}
                />
              ) : (
                <>
                  <BotSkillsAndNotesTab
                    environmentId={environmentId}
                    explicitEnvironmentId={search.environmentId}
                    bot={bot}
                  />

                  {activeAssignments.length > 0 ? (
                    <BotTasksTab
                      environmentId={environmentId}
                      activeAssignments={activeAssignments}
                      recentAssignments={[]}
                      shellsByThreadId={shellsByThreadId}
                      groupsById={groupsById}
                      spaces={spaces}
                      projectNamesById={projectNamesById}
                    />
                  ) : null}

                  <BotDirectChatTab
                    botName={bot.name}
                    isLightBot={lightChat.isLightBot}
                    directAssignments={directAssignments}
                    effectiveThreadKey={effectiveThreadKey}
                    activeDirectAssignment={activeDirectAssignment}
                    mountedJoinedSpaces={mountedJoinedSpaces}
                    launchTarget={launchTarget}
                    dispatchReadiness={dispatchReadiness}
                    shellsByThreadId={shellsByThreadId}
                    onSelectThreadKey={setSelectedThreadKey}
                    onSelectPreferredSpaceId={setPreferredSpaceId}
                    messagesNode={
                      lightChat.isLightBot ? (
                        <BotLightDirectMessagesView
                          environmentId={environmentId}
                          conversationId={lightChat.directConversationId}
                          bot={bot}
                          messages={lightChat.messages}
                          runs={lightChat.runs}
                        />
                      ) : activeDirectAssignment ? (
                        <BotDirectThreadMessagesView
                          environmentId={environmentId}
                          threadId={activeDirectAssignment.threadId}
                          turnItems={buildBotAssignmentTurnItems(activeDirectAssignment, bot)}
                          bot={bot}
                          spaceTitle={activeDirectSpaceMeta?.spaceTitle ?? null}
                          mountLabel={activeDirectSpaceMeta?.mountLabel ?? null}
                          branch={
                            shellsByThreadId.get(activeDirectAssignment.threadId)?.branch ?? null
                          }
                          cwd={
                            activeDirectAssignment.projectId
                              ? projectRootsById.get(activeDirectAssignment.projectId)
                              : undefined
                          }
                        />
                      ) : null
                    }
                  />
                </>
              )}
            </div>
          </div>
        </ScrollArea>

        {showUnifiedNotePage && bot.lifecycle !== "proposed" ? (
          <BotDirectComposerFooter
            explicitEnvironmentId={search.environmentId}
            botName={bot.name}
            dispatchReadiness={dispatchReadiness}
            isPausedOrHeld={isPausedOrHeld}
            composerRef={composerRef}
            composerText={composerText}
            composerError={composerError}
            sending={sending}
            onChangeComposerText={(next) => {
              setComposerText(next);
              if (composerError !== null) setComposerError(null);
            }}
            onSubmit={() => {
              void handleSendDirectMessage();
            }}
            onSelectTab={setTab}
          />
        ) : null}
      </div>

      {groupDialogOpen ? (
        <CreateGroupDialog
          open
          onOpenChange={setGroupDialogOpen}
          environmentId={environmentId}
          bots={(roster?.bots ?? []).filter((candidate) => candidate.lifecycle === "active")}
          initialMemberBotId={bot.id}
          initialSpaceId={joinedSpaces[0]?.spaceId ?? null}
        />
      ) : null}

      {keepDialogOpen ? (
        <KeepTemporaryBotDialog
          open
          onOpenChange={(nextOpen) => handleDetailDialogOpenChange("keep", nextOpen)}
          environmentId={environmentId}
          bot={bot}
          categories={categories}
        />
      ) : null}

      {customizeProposalOpen && bot.lifecycle === "proposed" ? (
        <CreateBotDialog
          open
          onOpenChange={setCustomizeProposalOpen}
          environmentId={environmentId}
          categories={categories}
          providerEntries={providerEntries}
          proposalBot={bot}
        />
      ) : null}

      {renameDialogOpen ? (
        <BotRenameDialog
          key={`${bot.id}:${bot.revision}`}
          initialName={bot.name}
          initialSummary={bot.summary}
          onOpenChange={(nextOpen) => handleDetailDialogOpenChange("rename", nextOpen)}
          onSubmit={handleRenameSubmit}
        />
      ) : null}

      <BotRemoveDialog
        open={removeDialogOpen}
        botName={bot.name}
        removing={removingBot}
        errorMessage={removeError}
        onOpenChange={(nextOpen) => {
          setRemoveDialogOpen(nextOpen);
          if (!nextOpen) setRemoveError(null);
        }}
        onConfirm={() => void handleArchiveBot()}
      />
    </SidebarInset>
  );
}
