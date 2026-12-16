import { useAtomValue } from "@effect/atom-react";
import { CommandId, type ThreadId } from "@t3tools/contracts";
import type { SilanBotThreadAssignment } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversationMessage,
  SilanMessageId,
  SilanQueuedMessage as ContractSilanQueuedMessage,
} from "@t3tools/contracts/silan/domain";
import { SilanCommandId, type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { createChatCanvasStore, resolveChatCanvasModel } from "../../components/chat/canvasStore";
import { ChatCanvas } from "../../components/chat/ChatCanvas";
import { type SilanComposerPopoverKind } from "../../components/silan/SilanComposerPillControls";
import { isSilanComposerExpanded } from "../../components/silan/silanComposerPill.logic";
import { SilanGroupDetailsCard } from "../../components/silan/SilanGroupDetailsCard";
import { resolveSilanRightPanelOpenAction } from "../../components/silan/SilanRightPanel.logic";
import { SilanRightPanelHost } from "../../components/silan/SilanRightPanelHost";
import { PopoverCreateHandle } from "../../components/ui/popover";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset, useSidebarInsetBackground } from "../../components/ui/sidebar";
import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  silanGroupPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { silanEnvironmentSearch } from "../shell/silanSearch";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { BotDecisionCard } from "./BotDecisionCard";
import { CreateBotDialog } from "./BotFlows";
import { silanBots, useSilanBotWorkspace } from "./botOperations";
import {
  buildGroupSilanTimelineEntries,
  clearBotGroupSearchOverlay,
  deriveBotAvatarRingState,
  resolveBotGroupOverlayState,
  resolveGroupBoundSpace,
  summarizeGroupActiveWork,
  summarizeGroupMemberPresence,
  type BotGroupDialog,
  type BotGroupSearch,
} from "./botState.logic";
import { GroupBlindReviewCard, StartBlindReviewDialog } from "./group/GroupBlindReviewCard";
import { GroupComposerSection } from "./group/GroupComposerSection";
import { AddGroupMemberDialog, DissolveGroupDialog, RenameGroupDialog } from "./group/GroupDialogs";
import { GroupEmptyShell, GroupPageHeader } from "./group/GroupPageHeader";
import {
  GroupBotStreamEntryView,
  GroupTimelineList,
  createGroupInlineNotice,
  type GroupInlineNotice,
  type GroupTimelineItem,
} from "./group/GroupStreamEntries";
import { useGroupComposerQueue } from "./group/useGroupComposerQueue";
import { useGroupMessageDispatch, useGroupModelSelection } from "./group/useGroupMessageDispatch";

import "../../components/silan/silanComposer.css";

export { CreateGroupDialog, DissolveGroupDialog } from "./group/GroupDialogs";

const emptySilanStateAtom = Atom.make(null);
const emptyRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
const emptyConfigAtom = Atom.make(null);
const emptyProvidersAtom = Atom.make<ReadonlyArray<never>>([]);
const emptyStreamErrorAtom = Atom.make<"access-denied" | "failed" | null>(null);
const emptyReadinessAtom = Atom.make<{ readonly status: "loading" }>({ status: "loading" });
const emptyBoolAtom = Atom.make(false);
const emptyQueuedMessagesAtom = Atom.make<ReadonlyArray<ContractSilanQueuedMessage>>([]);

export function SilanGroupPage({
  groupId,
  search,
}: {
  readonly groupId: string;
  readonly search: BotGroupSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const spacesView = useSilanSpaces(environmentId);
  const spacesSupported = useAtomValue(
    environmentId !== null && typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(environmentId)
      : emptyBoolAtom,
  );
  const mountableProjectsQuery = useEnvironmentQuery(
    environmentId !== null && spacesSupported && typeof silan.mountableProjectsAtom === "function"
      ? silan.mountableProjectsAtom(environmentId, null)
      : null,
  );
  const mountableProjects = mountableProjectsQuery.data?.projects ?? [];
  const serverConfig = useAtomValue(
    environmentId !== null ? serverEnvironment.configValueAtom(environmentId) : emptyConfigAtom,
  );
  const rawProviders = useAtomValue(
    environmentId !== null ? providersIgnoringCheckedAtAtom(environmentId) : emptyProvidersAtom,
  );

  const stopBot = useAtomCommand(silanBots.stopBot, { reportFailure: false });
  const stopSilanRun = useAtomCommand(silan.stopRun, { reportFailure: false });
  const [stoppingGroup, setStoppingGroup] = useState(false);
  const [blindReviewDialogOpen, setBlindReviewDialogOpen] = useState(false);

  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [canvasStore] = useState(() => createChatCanvasStore());
  const [groupDetailsPopoverHandle] = useState(() => PopoverCreateHandle());
  const groupDetailsAnchorRef = useRef<HTMLElement | null>(null);

  const [localDialog, setLocalDialog] = useState<BotGroupDialog | null>(null);
  const dissolveDismissedByCompletionRef = useRef(false);
  // Kept alive behind Settings: URL-driven dialogs and panels must not open over it.
  const { background } = useSidebarInsetBackground();
  const overlayState = resolveBotGroupOverlayState(search, localDialog);
  const activeDialog = background ? null : overlayState.activeDialog;
  const openManagePanel = background ? false : overlayState.openManagePanel;
  const dissolveDialogOpen = activeDialog === "dissolve";
  const renameDialogOpen = activeDialog === "rename";
  const addMemberDialogOpen = activeDialog === "addMember";

  const handleGroupDialogOpenChange = (target: BotGroupDialog, nextOpen: boolean) => {
    if (target === "dissolve" && nextOpen) {
      dissolveDismissedByCompletionRef.current = false;
    }
    setLocalDialog((prev) => (nextOpen ? target : prev === target ? null : prev));
    if (target === "dissolve" && !nextOpen && dissolveDismissedByCompletionRef.current) {
      dissolveDismissedByCompletionRef.current = false;
      return;
    }
    if (!nextOpen && search.dialog === target) {
      void navigate({
        to: "/groups/$groupId",
        params: { groupId },
        search: clearBotGroupSearchOverlay(search, "dialog"),
        replace: true,
      });
    }
  };

  const [createBotTab, setCreateBotTab] = useState<"template" | "silan" | null>(null);
  const [openPillPopover, setOpenPillPopover] = useState<SilanComposerPopoverKind>(null);
  const [sending, setSending] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [groupNotices, setGroupNotices] = useState<ReadonlyArray<GroupInlineNotice>>([]);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerFormRef = useRef<HTMLFormElement | null>(null);
  const groupManualStoppedRef = useRef<boolean>(false);

  const hostRef = environmentId !== null ? silanGroupPanelRef(environmentId, groupId) : null;
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, hostRef),
  );
  const groupDetailsInlineOpen = useRightPanelStore((state) =>
    hostRef
      ? selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "inline")
      : false,
  );
  const groupDetailsPopoverOpen = useRightPanelStore((state) =>
    hostRef
      ? selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "popover")
      : false,
  );
  const detailsCardMode = useStore(
    canvasStore,
    (s) =>
      resolveChatCanvasModel({
        measurements: s.measurements,
        detailsCardMeasurement: s.detailsCardMeasurement,
        threadRef: hostRef,
        preview: null,
        detailsCardInlineOpen: groupDetailsInlineOpen,
      }).detailsCardMode,
  );
  const groupDetailsOpen =
    detailsCardMode === "inline" ? groupDetailsInlineOpen : groupDetailsPopoverOpen;

  const prevOpenManagePanelRef = useRef(false);
  const prevGroupDetailsOpenRef = useRef(groupDetailsOpen);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the external right-panel store when URL search requests panel=manage and clears the query param when the user closes the panel
  useEffect(() => {
    const wasOpenManage = prevOpenManagePanelRef.current;
    const wasDetailsOpen = prevGroupDetailsOpenRef.current;
    prevOpenManagePanelRef.current = openManagePanel;
    prevGroupDetailsOpenRef.current = groupDetailsOpen;

    if (!hostRef) return;
    if (openManagePanel && !wasOpenManage) {
      const store = useRightPanelStore.getState();
      store.setThreadPanelOpen(hostRef, "inline", true);
      if (detailsCardMode === "popover") {
        store.setThreadPanelOpen(hostRef, "popover", true);
      }
      return;
    }
    if (
      openManagePanel &&
      wasDetailsOpen &&
      !groupDetailsOpen &&
      router.state.location.pathname === `/groups/${groupId}`
    ) {
      void navigate({
        to: "/groups/$groupId",
        params: { groupId },
        search: clearBotGroupSearchOverlay(search, "panel"),
        replace: true,
      });
    }
  }, [
    detailsCardMode,
    groupDetailsOpen,
    groupId,
    hostRef,
    navigate,
    openManagePanel,
    router,
    search,
  ]);

  const roster = workspace.roster;
  const group = roster?.groups.find((candidate) => candidate.id === groupId) ?? null;

  useAtomValue(
    environmentId !== null ? silan.streamErrorAtom(environmentId) : emptyStreamErrorAtom,
  );
  useAtomValue(
    environmentId !== null && group?.conversationId
      ? silan.runStreamError(environmentId)(group.conversationId)
      : emptyStreamErrorAtom,
  );
  const silanReadiness = useAtomValue(
    environmentId !== null ? silan.readinessAtom(environmentId) : emptyReadinessAtom,
  );
  const silanState = useAtomValue(
    environmentId !== null ? silan.stateAtom(environmentId) : emptySilanStateAtom,
  );
  const detailQuery = useEnvironmentQuery(
    environmentId !== null && group?.conversationId
      ? silan.detailAtom(environmentId, group.conversationId)
      : null,
  );
  const runsState = useAtomValue(
    environmentId !== null && group?.conversationId
      ? silan.runs(environmentId)(group.conversationId)
      : emptyRunsAtom,
  );
  const groupServerQueueEnabled = useAtomValue(
    environmentId !== null ? silan.queueCapability(environmentId) : emptyBoolAtom,
  );
  const serverGroupQueuedMessages = useAtomValue(
    environmentId !== null && group?.conversationId
      ? silan.queuedMessages(environmentId)(group.conversationId)
      : emptyQueuedMessagesAtom,
  );
  const conversationDetail =
    group?.conversationId && silanState ? silanState.details.get(group.conversationId) : undefined;

  const bots = roster?.bots ?? [];
  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const providerLabelsByInstanceId = new Map(
    providerEntries.map((entry) => [String(entry.instanceId), entry.displayName] as const),
  );

  const boundSpaceResolved = group ? resolveGroupBoundSpace(group, spacesView.spaces) : null;
  const defaultMountBranch =
    boundSpaceResolved?.primaryMount?.currentBranch ??
    boundSpaceResolved?.primaryMount?.defaultBranch ??
    null;

  const runningThreadIds = new Set<ThreadId>();
  for (const bot of bots) {
    if (
      (bot.activity.state === "thinking" ||
        bot.activity.state === "working" ||
        bot.activity.state === "needsYou") &&
      bot.activity.threadId
    ) {
      runningThreadIds.add(bot.activity.threadId);
    }
  }

  const groupAssignments = group
    ? (roster?.threadAssignments ?? []).filter((assignment) => assignment.groupId === group.id)
    : [];
  const shellsByThreadId = new Map<ThreadId, { readonly branch: string | null }>(
    groupAssignments.map((assignment) => [assignment.threadId, { branch: defaultMountBranch }]),
  );
  const activeWorkSummary = group
    ? summarizeGroupActiveWork({
        groupId: group.id,
        threadAssignments: roster?.threadAssignments ?? [],
        botsById,
        runningThreadIds,
      })
    : null;
  const groupDecisions = group
    ? (roster?.pendingDecisions ?? []).filter(
        (decision) =>
          decision.verdict === "pendingUser" &&
          groupAssignments.some((assignment) => assignment.threadId === decision.threadId),
      )
    : [];
  const presence = group
    ? summarizeGroupMemberPresence({
        group,
        botsById,
        threadAssignments: groupAssignments,
        runningThreadIds,
        pendingDecisions: groupDecisions,
      })
    : null;

  const activeSilanRunInGroup =
    Array.from(runsState.values()).find((run) => run.status === "running") ?? null;
  const groupReplying = Boolean(activeSilanRunInGroup) || (activeWorkSummary?.activeCount ?? 0) > 0;

  const modelSelection = useGroupModelSelection({ environmentId, serverConfig });

  const dispatchGroupMessage = useGroupMessageDispatch({
    environmentId,
    group,
    botsById,
    runnerOverrides: roster?.runnerOverrides,
    rawProviders,
    providerLabelsByInstanceId,
    spaces: spacesView.spaces,
    serverConfig,
    silanReadiness,
    currentConversation: conversationDetail?.conversation ?? null,
    savedModel: modelSelection.savedModel,
    resolvedComposerModel: modelSelection.resolvedComposerModel,
    sending,
    onSetSending: setSending,
    onSetActionError: setActionError,
    onSetComposerOverrides: modelSelection.setComposerOverrides,
    onAppendNotice: (notice) => {
      if (!group) return;
      setGroupNotices((prev) => [...prev, createGroupInlineNotice(group.id, notice)]);
    },
    onRefreshConversationDetail: detailQuery.refresh,
  });

  const interruptActiveAssignments = async () => {
    if (!environmentId || !activeWorkSummary || activeWorkSummary.activeBotIds.length === 0) {
      return;
    }
    await Promise.allSettled(
      activeWorkSummary.activeBotIds.map((botId) =>
        stopBot({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            botId,
            hold: false,
          },
        }),
      ),
    );
  };

  const handleStopGroupActive = async () => {
    if (stoppingGroup || !environmentId || !group) return;
    setStoppingGroup(true);
    groupManualStoppedRef.current = true;
    const tasks: Array<Promise<unknown>> = [];
    if (activeSilanRunInGroup && group.conversationId) {
      tasks.push(
        stopSilanRun({
          environmentId,
          input: {
            conversationId: group.conversationId,
            runId: activeSilanRunInGroup.id,
            commandId: CommandId.make(randomUUID()),
          },
        }),
      );
    }
    for (const botId of activeWorkSummary?.activeBotIds ?? []) {
      tasks.push(
        stopBot({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            botId,
            hold: false,
          },
        }),
      );
    }
    await Promise.allSettled(tasks);
    setStoppingGroup(false);
  };

  const composerQueue = useGroupComposerQueue({
    environmentId,
    groupId,
    group,
    rosterBots: bots,
    runnerOverrides: roster?.runnerOverrides,
    rawProviders,
    providerLabelsByInstanceId,
    groupAssignments,
    shellsByThreadId,
    presence,
    groupServerQueueEnabled,
    serverGroupQueuedMessages,
    groupReplying,
    sending,
    savedModel: modelSelection.savedModel,
    resolvedComposerModel: modelSelection.resolvedComposerModel,
    composerRef,
    onSetSending: setSending,
    onSetActionError: setActionError,
    onSetComposerOverrides: modelSelection.setComposerOverrides,
    onDispatchMessage: dispatchGroupMessage,
    onStopGroupActive: handleStopGroupActive,
    onInterruptActiveAssignments: interruptActiveAssignments,
    groupManualStoppedRef,
  });

  if (selection.status === "select-environment" || environmentId === null) {
    return (
      <GroupEmptyShell
        headerTitle={gt("Group", { $context: "silan group breadcrumb" })}
        emptyTitle={
          selection.status === "select-environment"
            ? gt("Choose a computer for Silan.")
            : selection.status === "loading"
              ? gt("Connecting to Silan…")
              : gt("No computer connected", { $context: "silan unconnected capsule" })
        }
      />
    );
  }

  if (workspace.isPending && group === null) {
    return <GroupEmptyShell headerTitle={gt("Loading Group…")} emptyTitle={gt("Loading Group…")} />;
  }

  if (!group || !activeWorkSummary || !presence) {
    return (
      <GroupEmptyShell
        headerTitle={gt("Group not found")}
        emptyTitle={gt("This Group could not be found or has been removed.")}
        backAction={{
          label: gt("Back to Bots"),
          onClick: () => void navigate({ to: "/bots", search: { environmentId } }),
        }}
      />
    );
  }

  const boundProject = (() => {
    const primaryMount = boundSpaceResolved?.primaryMount;
    if (primaryMount && primaryMount.workspaceRoot !== null) {
      return {
        id: primaryMount.projectId,
        title: primaryMount.label ?? primaryMount.repoTitle ?? primaryMount.workspaceRoot,
        workspaceRoot: primaryMount.workspaceRoot,
      };
    }
    if (group.projectId) {
      const mountable = mountableProjects.find((p) => p.projectId === group.projectId);
      if (mountable) {
        return {
          id: mountable.projectId,
          title: mountable.title,
          workspaceRoot: mountable.workspaceRoot,
        };
      }
    }
    return null;
  })();

  const activeBranch =
    activeWorkSummary.activeAssignments
      .map((a) => shellsByThreadId.get(a.threadId)?.branch ?? null)
      .find((b): b is string => Boolean(b)) ?? null;

  const activeBlindReview = group.activeBlindReview ?? null;
  const blindReviewActive =
    activeBlindReview !== null &&
    (activeBlindReview.status === "round1_sealed" ||
      activeBlindReview.status === "round2_critique" ||
      activeBlindReview.status === "synthesizing");
  const eligibleBlindReviewSeats = group.members.filter((m) => {
    const bot = botsById.get(m.botId);
    return bot !== undefined && bot.lifecycle === "active" && bot.holds.length === 0;
  }).length;
  const canStartBlindReview = eligibleBlindReviewSeats >= 2;

  const leadName =
    group.lead.kind === "silan"
      ? "Silan"
      : (botsById.get(group.lead.botId)?.name ?? group.lead.botId);
  const participantCount = group.members.length + (group.lead.kind === "silan" ? 1 : 0);

  const presenceSummaryText =
    presence.workingCount > 0 && presence.waitingCount > 0
      ? gt("{working} working · {waiting} waiting on you", {
          working: presence.workingCount,
          waiting: presence.waitingCount,
        })
      : presence.workingCount > 0
        ? gt("{working} working", { working: presence.workingCount })
        : presence.waitingCount > 0
          ? gt("{waiting} waiting on you", { waiting: presence.waitingCount })
          : gt("{count} members", { count: participantCount });

  const openAssignmentInPanel = (
    assignment: SilanBotThreadAssignment,
    subtab?: "steps" | "diff" | "terminal",
  ) => {
    if (!hostRef) return;
    const bot = botsById.get(assignment.botId);
    useRightPanelStore.getState().openSilanWork(hostRef, {
      workKey: `thread:${assignment.threadId}`,
      threadId: assignment.threadId,
      botId: assignment.botId,
      avatarSeed: bot?.avatar.seed,
      title: assignment.headline ?? bot?.name ?? assignment.botId,
      ...(subtab ? { subtab } : {}),
      ...(group.conversationId ? { conversationId: group.conversationId } : {}),
    });
  };

  const handleToggleRightPanel = () => {
    if (!hostRef) return;
    const store = useRightPanelStore.getState();
    if (rightPanelState.isOpen) {
      store.setMaximized(hostRef, false);
      store.close(hostRef);
      return;
    }
    const action = resolveSilanRightPanelOpenAction({
      surfaceCount: rightPanelState.surfaces.length,
      hasAssociatedWork: Boolean(groupAssignments[0]),
    });
    if (action === "open-work" && groupAssignments[0]) {
      openAssignmentInPanel(groupAssignments[0], "diff");
      return;
    }
    store.show(hostRef);
  };

  const composerExpanded = isSilanComposerExpanded({
    text: composerQueue.composerText,
    hasAttachments: false,
  });

  const silanMessages: ReadonlyArray<SilanConversationMessage> = conversationDetail?.messages ?? [];
  const silanUserTexts = new Set(silanMessages.map((m) => m.content.trim()));
  const knownMentionNames = [
    "Silan",
    ...group.members
      .map((m) => botsById.get(m.botId)?.name)
      .filter((name): name is string => Boolean(name)),
  ];

  const composerPlaceholder = groupReplying ? gt("Send to chime in") : gt("@ to mention");

  const timelineItems: Array<GroupTimelineItem> = [
    ...buildGroupSilanTimelineEntries(silanMessages, runsState),
  ];
  for (const assignment of groupAssignments) {
    const sortMs = Date.parse(assignment.createdAt) || 0;
    timelineItems.push({
      key: `b:${assignment.threadId}`,
      sortMs,
      kind: "botAssignment",
      assignment,
    });
  }
  for (const notice of groupNotices) {
    if (notice.groupId !== group.id) continue;
    timelineItems.push({
      key: `n:${notice.id}`,
      sortMs: notice.sortMs,
      kind: "notice",
      notice,
    });
  }
  timelineItems.sort((a, b) => a.sortMs - b.sortMs);

  const silanReplying = [...runsState.values()].some(
    (run) => run.status === "running" || run.status === "queued",
  );

  const spaceSealState =
    presence.spaceTileState === "needsYou"
      ? "wait"
      : presence.spaceTileState === "working"
        ? "work"
        : "idle";

  return (
    <>
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <GroupPageHeader
          anchorRef={groupDetailsAnchorRef}
          environmentId={environmentId}
          group={group}
          boundSpaceResolved={boundSpaceResolved}
          spaceSealState={spaceSealState}
          botsById={botsById}
          presence={presence}
          leadName={leadName}
          participantCount={participantCount}
          presenceSummaryText={presenceSummaryText}
          detailsCardMode={detailsCardMode}
          groupDetailsOpen={groupDetailsOpen}
          groupDetailsPopoverHandle={groupDetailsPopoverHandle}
          rightPanelOpen={rightPanelState.isOpen}
          canStartBlindReview={canStartBlindReview}
          blindReviewActive={blindReviewActive}
          onStartBlindReview={() => setBlindReviewDialogOpen(true)}
          onToggleGroupDetails={() => {
            if (!hostRef) return;
            useRightPanelStore
              .getState()
              .toggleThreadPanel(hostRef, detailsCardMode === "inline" ? "inline" : "popover");
          }}
          onToggleInlineGroupDetails={() => {
            if (hostRef) {
              useRightPanelStore.getState().toggleThreadPanel(hostRef, "inline");
            }
          }}
          onToggleRightPanel={handleToggleRightPanel}
        />

        <div data-panel-animations="true" className="flex min-h-0 flex-1 overflow-hidden">
          <ChatCanvas
            store={canvasStore}
            threadRef={hostRef}
            preview={null}
            composerOverlayElement={composerOverlayElement}
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <ScrollArea className="min-h-0 flex-1">
                <div
                  style={{
                    paddingInlineStart: "var(--chat-lane-inset-start, 0px)",
                    paddingInlineEnd: "var(--chat-lane-inset-end, 0px)",
                  }}
                  className="py-5"
                >
                  <div data-silan-grp-lane="" className="flex flex-col gap-5">
                    <GroupBlindReviewCard
                      environmentId={environmentId}
                      group={group}
                      botsById={botsById}
                      cwd={boundProject?.workspaceRoot}
                    />

                    {groupDecisions.map((decision) => (
                      <div key={decision.id} className="max-w-125">
                        <BotDecisionCard
                          environmentId={environmentId}
                          decision={decision}
                          botName={botsById.get(decision.botId)?.name ?? decision.botId}
                        />
                      </div>
                    ))}

                    <GroupTimelineList
                      environmentId={environmentId}
                      conversationId={group.conversationId}
                      isSilanLead={group.lead.kind === "silan"}
                      groupGoal={group.goal}
                      cwd={boundProject?.workspaceRoot}
                      timelineItems={timelineItems}
                      knownMentionNames={knownMentionNames}
                      lastLandedGroupContent={composerQueue.lastLandedGroupContent}
                      renderBotAssignment={(assignment, key) => {
                        const shell = shellsByThreadId.get(assignment.threadId);
                        const memberBot = botsById.get(assignment.botId);
                        const ring =
                          presence.ringByBotId.get(assignment.botId) ??
                          (memberBot ? deriveBotAvatarRingState(memberBot) : "idle");
                        const isRunning = presence.runningBotIds.has(assignment.botId);
                        const isWaiting = presence.waitingBotIds.has(assignment.botId);
                        return (
                          <GroupBotStreamEntryView
                            key={key}
                            environmentId={environmentId}
                            assignment={assignment}
                            turnItems={[]}
                            bot={memberBot}
                            ringState={ring}
                            branch={shell?.branch ?? null}
                            running={isRunning}
                            waiting={isWaiting}
                            cwd={boundProject?.workspaceRoot}
                            knownMentionNames={knownMentionNames}
                            silanUserTexts={silanUserTexts}
                            onOpenDiffInPanel={() => openAssignmentInPanel(assignment, "diff")}
                            onExpandInPanel={() => {
                              openAssignmentInPanel(assignment, "steps");
                              if (hostRef) {
                                useRightPanelStore.getState().setMaximized(hostRef, true);
                              }
                            }}
                          />
                        );
                      }}
                    />
                  </div>
                </div>
              </ScrollArea>

              {group.lifecycle === "active" ? (
                <GroupComposerSection
                  environmentId={environmentId}
                  composerOverlayRef={setComposerOverlayElement}
                  composerRef={composerRef}
                  composerFormRef={composerFormRef}
                  actionError={actionError}
                  activeAtTrigger={composerQueue.activeAtTrigger}
                  atTriggerKey={composerQueue.atTriggerKey}
                  filteredAtOptions={composerQueue.filteredAtOptions}
                  clampedAtIndex={composerQueue.clampedAtIndex}
                  onSetActiveAtIndex={composerQueue.setActiveAtIndex}
                  onSelectAtOption={composerQueue.selectAtOption}
                  onSetDismissedAtKey={composerQueue.setDismissedAtKey}
                  groupQueueScopeKey={composerQueue.groupQueueScopeKey}
                  displayGroupQueueItems={composerQueue.displayGroupQueueItems}
                  groupQueueState={composerQueue.groupQueueState}
                  groupReplying={groupReplying}
                  silanReplying={silanReplying}
                  stoppingGroup={stoppingGroup}
                  sending={sending}
                  composerExpanded={composerExpanded}
                  composerText={composerQueue.composerText}
                  composerPlaceholder={composerPlaceholder}
                  sendShortcut={sendShortcut}
                  knownMentionNames={knownMentionNames}
                  modelChoices={modelSelection.modelChoices}
                  resolvedComposerModel={modelSelection.resolvedComposerModel}
                  effectiveFavorites={modelSelection.effectiveFavorites}
                  recentModelIds={modelSelection.recentModelIds}
                  canToggleFavorite={Boolean(
                    environmentId &&
                    modelSelection.savedModel &&
                    modelSelection.canUpdateSilanModel,
                  )}
                  openPillPopover={openPillPopover}
                  onOpenPillPopoverChange={(next) => {
                    if (next !== null && composerQueue.atTriggerKey) {
                      composerQueue.setDismissedAtKey(composerQueue.atTriggerKey);
                    }
                    setOpenPillPopover(next);
                  }}
                  onChangeComposerText={(nextValue, selectionStart) => {
                    composerQueue.setComposerText(nextValue);
                    composerQueue.setCaretOffset(selectionStart);
                    composerQueue.setActiveAtIndex(0);
                    composerQueue.setDismissedAtKey(null);
                    if (openPillPopover !== null) setOpenPillPopover(null);
                  }}
                  onChangeCaretOffset={composerQueue.setCaretOffset}
                  onSelectModel={modelSelection.handleSelectModel}
                  onSelectEffort={modelSelection.handleSelectEffort}
                  onToggleFavoriteModel={modelSelection.handleToggleFavoriteModel}
                  onStopGroupActive={() => void handleStopGroupActive()}
                  onSendGroupMessage={() => void composerQueue.handleSendGroupMessage()}
                  onSendGroupQueuedNow={(id) => void composerQueue.handleSendGroupQueuedNow(id)}
                  onSaveGroupQueuedEdit={() => void composerQueue.handleSaveGroupQueuedEdit()}
                  onWithdrawGroupQueued={(id) => void composerQueue.handleWithdrawGroupQueued(id)}
                  onReorderGroupQueued={(id, direction) =>
                    void composerQueue.handleReorderGroupQueued(id, direction)
                  }
                  onMergeGroupQueued={() => void composerQueue.handleMergeGroupQueued()}
                  onUndoMergeGroupQueued={() => void composerQueue.handleUndoMergeGroupQueued()}
                />
              ) : null}
            </div>

            {hostRef && !background ? (
              <SilanGroupDetailsCard
                hostRef={hostRef}
                anchor={groupDetailsAnchorRef}
                handle={groupDetailsPopoverHandle}
                environmentId={environmentId}
                group={group}
                bots={bots}
                spaces={spacesView.spaces.map((space) => ({
                  id: space.id,
                  title: space.title,
                  isPureResearch: space.mounts.length === 0,
                }))}
                boundSpace={
                  boundSpaceResolved
                    ? {
                        id: boundSpaceResolved.space.id,
                        title: boundSpaceResolved.space.title,
                        isPureResearch: boundSpaceResolved.space.mounts.length === 0,
                      }
                    : null
                }
                spaceTileState={presence.spaceTileState}
                providerEntries={providerEntries}
                runnerOverrides={roster?.runnerOverrides}
                providerLabelsByInstanceId={providerLabelsByInstanceId}
                runningBotIds={presence.runningBotIds}
                waitingBotIds={presence.waitingBotIds}
                onRequestDissolve={() => handleGroupDialogOpenChange("dissolve", true)}
                onRequestCreateBot={(tab) => setCreateBotTab(tab)}
              />
            ) : null}
          </ChatCanvas>
        </div>

        {blindReviewDialogOpen ? (
          <StartBlindReviewDialog
            key={`blind-review:${group.id}:${group.revision}`}
            open
            onOpenChange={setBlindReviewDialogOpen}
            environmentId={environmentId}
            group={group}
            botsById={botsById}
            initialSubject={composerQueue.composerText}
          />
        ) : null}

        {createBotTab !== null ? (
          <CreateBotDialog
            key={`group-create-bot:${group.id}:${createBotTab}`}
            open
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setCreateBotTab(null);
            }}
            environmentId={environmentId}
            categories={roster?.categories ?? []}
            providerEntries={providerEntries}
            initialTab={createBotTab}
            initialSpaceId={group.spaceId ?? null}
            autoJoinGroupId={group.id}
          />
        ) : null}

        {renameDialogOpen ? (
          <RenameGroupDialog
            key={`${group.id}:${group.revision}`}
            environmentId={environmentId}
            group={group}
            onOpenChange={(nextOpen) => handleGroupDialogOpenChange("rename", nextOpen)}
          />
        ) : null}

        {addMemberDialogOpen ? (
          <AddGroupMemberDialog
            key={`${group.id}:${group.revision}`}
            environmentId={environmentId}
            group={group}
            bots={bots}
            onOpenChange={(nextOpen) => handleGroupDialogOpenChange("addMember", nextOpen)}
            onRequestCreateBot={(tab) => setCreateBotTab(tab)}
          />
        ) : null}

        <DissolveGroupDialog
          open={dissolveDialogOpen}
          onOpenChange={(nextOpen) => handleGroupDialogOpenChange("dissolve", nextOpen)}
          environmentId={environmentId}
          group={group}
          activeBotIds={activeWorkSummary.activeBotIds}
          primaryBotName={activeWorkSummary.primaryBotName}
          activeCount={activeWorkSummary.activeCount}
          activeBranch={activeBranch}
          onDissolved={() => {
            dissolveDismissedByCompletionRef.current = true;
            void navigate({
              to: "/bots",
              search: silanEnvironmentSearch(search.environmentId),
            });
          }}
        />
      </SidebarInset>

      {hostRef ? (
        <SilanRightPanelHost
          hostRef={hostRef}
          environmentId={environmentId}
          project={boundProject}
          onAddSilanWork={
            groupAssignments[0]
              ? () => openAssignmentInPanel(groupAssignments[0]!, "diff")
              : () => {}
          }
          silanWorkAvailable={groupAssignments.length > 0}
        />
      ) : null}
    </>
  );
}
