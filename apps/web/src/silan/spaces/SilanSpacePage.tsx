import { useAtomValue } from "@effect/atom-react";
import {
  emptySilanState,
  selectPendingSilanCredentialRequests,
} from "@t3tools/client-runtime/state/silan";
import { CommandId } from "@t3tools/contracts";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type {
  SilanConversationId,
  SilanSpaceMountId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanListNotesInput, SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  FolderGit2Icon,
  KeyRoundIcon,
  PencilIcon,
  PinIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { SilanComposer } from "../../components/silan/SilanConversation";
import {
  SilanMemoryDrawer,
  SilanMemoryTopbarButton,
} from "../../components/silan/SilanMemoryTopbarButton";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset, useSidebarInsetBackground } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn, randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { navigateToSilanCompanion } from "../shell/silanCompanionNavigation";
import { openSilanNote } from "../shell/silanNavigation";
import { silanEnvironmentSearch, silanSettingsSearch } from "../shell/silanSearch";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
  useSilanShellEnvironmentState,
} from "../shell/silanShellState";
import {
  SilanSpaceCredentialsPanel,
  SilanSpaceCredentialsTopbarButton,
  useSilanSpaceCredentialsState,
} from "./credentials/SilanSpaceCredentialsPanel";
import { SilanSpaceCommandMetrics } from "./SilanSpaceCommandMetrics";
import { SilanSpaceGitTopology } from "./SilanSpaceGitTopology";
import { SilanSpaceHeaderAndProgress } from "./SilanSpaceHeader";
import { SilanSpaceLiveWorksSection } from "./SilanSpaceLiveWorksSection";
import { SilanCreateSpaceDialog, SilanSpaceMountDialog } from "./SilanSpaceMountDialog";
import { resolveSilanSpaceMounts } from "./silanSpaceMounts.logic";
import { isFreshSilanSpace, SilanSpaceStarterCard } from "./SilanSpaceStarterCard";
import {
  SilanSpaceMountStrip,
  SpaceCompanionsAndMountsSection,
  SpaceCredentialsSummaryRow,
  SpaceNotesSection,
  SpaceTopicsSection,
  SpaceWorkflowsSection,
} from "./SilanSpaceSections";
import { partitionSpaceLiveWorks, resolveSilanSpaceRingState } from "./silanSpaceLiveWorks.logic";
import {
  computeSpaceCommandMetrics,
  type SpaceTopologyMountInput,
} from "./silanSpaceTopology.logic";
import { resolveSilanListTruncation } from "../shell/silanListTruncation.logic";
import { silanSpaceWorksQueryAtom } from "./silanSpaceWorksQuery";
import {
  patchSpaceRouteSearch,
  resolveSpaceActiveTab,
  resolveSpaceDelegationMountState,
  resolveSpaceDialogFromSearch,
  resolveSpacePageLoadState,
  SILAN_SPACE_WORKFLOWS_ENABLED,
  type SilanSpaceDialog,
  type SilanSpaceTab,
  type SpaceRouteSearch,
} from "./silanSpaces.logic";
import { useSilanSpacesState } from "./silanSpacesState";

const noCapabilityAtom = Atom.make(false);
const emptySilanStateAtom = Atom.make(emptySilanState);
const emptyBotRosterAtom = Atom.make(
  AsyncResult.initial<import("@t3tools/contracts/silan/bots").SilanGetBotRosterResult>(),
);
const emptyEnvironmentWorksAtom = Atom.make<ReadonlyArray<SilanWork>>([]);
const emptyCredentialRequestsAtom = Atom.make<ReadonlyArray<SilanCredentialRequestRecord>>([]);
const emptyNotesInput: SilanListNotesInput = { lifecycle: "active" };

export function SilanSpacePage({
  spaceId,
  search,
}: {
  readonly spaceId: string;
  readonly search: SpaceRouteSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();

  const { now: shellNow } = useSilanShellEnvironmentState();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const ready = environmentId !== null && selection.status === "ready";

  const {
    spaces,
    isPending: spacesPending,
    mountableProjects,
    mountSharingMap,
    assignConversationToSpace,
    setSpaceStatus,
    updateSpaceMeta,
    updateSpaceProgress,
    setSpaceMounts,
    createAndAttachLocalMount,
    unmountFromSpace,
    setDefaultSpaceMount,
    setNoteSpace,
    toggleSpaceBot,
  } = useSilanSpacesState(environmentId);

  const silanState = useAtomValue(ready ? silan.stateAtom(environmentId) : emptySilanStateAtom);
  useEnvironmentQuery(ready ? silan.listAtom(environmentId) : null);

  const notesSupported = useAtomValue(
    ready ? silan.notesCapability(environmentId) : noCapabilityAtom,
  );
  const notesQuery = useEnvironmentQuery(
    ready && notesSupported ? silan.notes.list({ environmentId, input: emptyNotesInput }) : null,
  );
  const allNotes: ReadonlyArray<SilanNotePage> = notesQuery.data?.pages ?? [];

  const memorySupported = useAtomValue(
    ready ? silan.memoryCapability(environmentId) : noCapabilityAtom,
  );
  const memoryQuery = useEnvironmentQuery(
    ready && memorySupported
      ? silan.memoryEntriesAtom(environmentId, { statuses: ["active"], limit: 100 })
      : null,
  );
  const allMemories = memoryQuery.data?.entries ?? [];
  const canSaveMessage = useAtomValue(
    ready ? silan.createConversation.permissionAtom(environmentId) : noCapabilityAtom,
  );

  const workSupported = useAtomValue(
    ready ? silan.workCapability(environmentId) : noCapabilityAtom,
  );
  const botRosterResult = useAtomValue(
    ready ? silan.botRosterAtom(environmentId) : emptyBotRosterAtom,
  );
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const environmentWorks = useAtomValue(
    ready ? silan.environmentWorksAtom(environmentId) : emptyEnvironmentWorksAtom,
  );
  const syncedPendingCredentialRequests = useAtomValue(
    ready && typeof silan.pendingCredentialRequestsAtom === "function"
      ? silan.pendingCredentialRequestsAtom(environmentId)
      : emptyCredentialRequestsAtom,
  );

  const mutateNotes = useAtomCommand(silan.notes.mutate, { reportFailure: false });
  const space = spaces.find((s) => s.id === spaceId) ?? null;

  const spaceWorksQuery = useEnvironmentQuery(
    ready && workSupported && space
      ? silanSpaceWorksQueryAtom({
          environmentId,
          input: { environmentId, spaceId: space.id, limit: 50 },
        })
      : null,
  );

  const activeTab = resolveSpaceActiveTab(search.tab);
  const { background } = useSidebarInsetBackground();
  const activeDialog = background ? null : resolveSpaceDialogFromSearch(search);
  const mountDialogOpen = activeDialog === "mount";
  const editMetaOpen = activeDialog === "edit";

  const updateSpaceSearch = (patch: {
    readonly tab?: SilanSpaceTab | undefined;
    readonly dialog?: SilanSpaceDialog | null | undefined;
  }) => {
    void navigate({
      to: "/spaces/$spaceId",
      params: { spaceId },
      replace: true,
      search: patchSpaceRouteSearch(search, patch),
    });
  };

  const setActiveTab = (tab: SilanSpaceTab) => updateSpaceSearch({ tab });
  const setMountDialogOpen = (open: boolean) =>
    updateSpaceSearch({ dialog: open ? "mount" : null });
  const setEditMetaOpen = (open: boolean) => updateSpaceSearch({ dialog: open ? "edit" : null });

  const [selectedMountId, setSelectedMountId] = useState<SilanSpaceMountId | null>(null);
  const [selectedTopologyFilterKey, setSelectedTopologyFilterKey] = useState<string | null>(null);
  const [focusedTopologyWorkId, setFocusedTopologyWorkId] = useState<SilanWorkId | null>(null);
  const credentialsPanelId = useId();
  const memoryPanelId = useId();
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const spaceCredentials = useSilanSpaceCredentialsState(environmentId, space?.id ?? null, ready);

  const preMountedById = new Map(mountableProjects.map((p) => [p.projectId, p]));
  const activeSpaceMounts = (space?.mounts ?? []).filter((m) => !m.missing);
  const primarySpaceMount =
    activeSpaceMounts.find((m) => m.isDefault) ?? activeSpaceMounts[0] ?? null;
  const secondarySpaceMount = activeSpaceMounts.find((m) => m.id !== primarySpaceMount?.id) ?? null;
  const primaryCwd =
    primarySpaceMount?.workspaceRoot ??
    (primarySpaceMount ? preMountedById.get(primarySpaceMount.projectId)?.workspaceRoot : null) ??
    "";
  const secondaryCwd =
    secondarySpaceMount?.workspaceRoot ??
    (secondarySpaceMount
      ? preMountedById.get(secondarySpaceMount.projectId)?.workspaceRoot
      : null) ??
    "";

  const primaryGitStatus = useEnvironmentQuery(
    ready && environmentId !== null && primaryCwd
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: primaryCwd, includeRemote: false },
        })
      : null,
  );
  const secondaryGitStatus = useEnvironmentQuery(
    ready && environmentId !== null && secondaryCwd
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: secondaryCwd, includeRemote: false },
        })
      : null,
  );

  const openCredentialsVault = () => {
    void navigate({
      to: "/settings/secrets",
      search: silanSettingsSearch(search.environmentId),
    });
  };

  const loadState = resolveSpacePageLoadState({
    selectionStatus: selection.status,
    environmentId,
    hasSpace: space !== null,
    spacesPending,
  });

  if (loadState === "loading") {
    return (
      <SidebarInset aria-busy="true" className="flex h-dvh min-h-0 flex-col overflow-hidden">
        <WorkspacePageHeader electron={isElectron}>
          <h1 className="text-sm font-medium text-foreground">
            <T>Space</T>
          </h1>
        </WorkspacePageHeader>
        <div
          role="status"
          data-silan-space-loading=""
          className="flex flex-1 items-center justify-center px-6 text-center"
        >
          <p className="text-sm text-muted-foreground">
            <T>Loading space…</T>
          </p>
        </div>
      </SidebarInset>
    );
  }

  if (loadState === "not-found" || !space || environmentId === null) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 flex-col overflow-hidden">
        <WorkspacePageHeader electron={isElectron}>
          <h1 className="text-sm font-medium text-foreground">
            <T>Space</T>
          </h1>
        </WorkspacePageHeader>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-sm text-muted-foreground">
            <T>This space was not found or is not available on this computer.</T>
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void navigate({
                to: "/silan",
                ...(search.environmentId
                  ? { search: { environmentId: search.environmentId } }
                  : {}),
              })
            }
          >
            <T>Back to Silan</T>
          </Button>
        </div>
      </SidebarInset>
    );
  }

  const resolvedMounts = resolveSilanSpaceMounts(
    space.mounts,
    mountableProjects,
    gt("Folder", { $context: "silan space mount" }),
  );

  const allPendingCredRequests =
    syncedPendingCredentialRequests.length > 0
      ? syncedPendingCredentialRequests
      : silanState.credentialRequests !== undefined
        ? selectPendingSilanCredentialRequests(silanState)
        : [];
  const spacePendingCredentialRequests = allPendingCredRequests.filter(
    (req) => req.spaceId === space.id,
  );

  const spaceWorks = (() => {
    const fromQuery = spaceWorksQuery.data?.works ?? [];
    const fromEnv = environmentWorks.filter((work) => work.spaceId === space.id);
    if (fromQuery.length === 0) return fromEnv;
    if (fromEnv.length === 0) return fromQuery;
    const seen = new Set(fromQuery.map((work) => work.id));
    return [...fromQuery, ...fromEnv.filter((work) => !seen.has(work.id))];
  })();
  const liveWorksPartition = partitionSpaceLiveWorks(spaceWorks, shellNow.getTime());

  const runningValidationWorkIds = new Set<SilanWorkId>();
  for (const entry of silanState.workValidation?.values() ?? []) {
    if (entry.status === "running") {
      runningValidationWorkIds.add(entry.workId);
    }
  }

  const topologyMounts: ReadonlyArray<SpaceTopologyMountInput> = resolvedMounts.map((item) => {
    const isPrimary = primarySpaceMount?.id === item.mount.id;
    const isSecondary = secondarySpaceMount?.id === item.mount.id;
    const gitData = isPrimary
      ? primaryGitStatus.data
      : isSecondary
        ? secondaryGitStatus.data
        : null;
    return {
      id: item.mount.id,
      title: item.title,
      workspaceRoot: item.workspaceRoot,
      isDefault: item.mount.isDefault,
      missing: item.mount.missing,
      isRepo:
        Boolean(gitData?.isRepo) ||
        spaceWorks.some((w) => w.delegation?.result?.gitHandoff !== undefined),
      branchName: gitData?.isRepo ? gitData.refName : "main",
    };
  });

  const commandMetrics = computeSpaceCommandMetrics({
    works: spaceWorks,
    pendingDecisionCount: spacePendingCredentialRequests.length,
    runningValidationWorkIds,
    nowMs: shellNow.getTime(),
  });

  const rosterBots = botRoster?.bots ?? [];
  const botsById = new Map(rosterBots.map((bot) => [bot.id, bot] as const));
  const spaceBots = rosterBots.filter((b) => space.botIds.includes(b.id));
  const availableBots = rosterBots.filter(
    (b) =>
      !space.botIds.includes(b.id) &&
      (b.tenancy !== "temporary" || b.spaceId === null || b.spaceId === space.id),
  );

  const spaceRingState = resolveSilanSpaceRingState({
    status: space.status,
    spaceId: space.id,
    mountProjectIds: space.mountProjectIds,
    spaceBots,
    pendingDecisions: botRoster?.pendingDecisions ?? [],
    liveWorks: liveWorksPartition,
    pendingCredentialRequests: spacePendingCredentialRequests,
  });

  const groupConversationIds = new Set(
    (botRoster?.groups ?? []).flatMap((g) => (g.conversationId ? [g.conversationId] : [])),
  );
  const spaceTopics = silanState.conversations.filter(
    (c) => c.lifecycle === "active" && c.spaceId === space.id && !groupConversationIds.has(c.id),
  );
  const looseTopics = silanState.conversations.filter(
    (c) =>
      c.lifecycle === "active" &&
      (c.spaceId === null || c.spaceId === undefined) &&
      !groupConversationIds.has(c.id),
  );
  const spaceNotes = allNotes.filter((n) => n.spaceId === space.id);
  const unlinkedNotes = allNotes.filter((n) => n.spaceId !== space.id);

  const delegationMountState = resolveSpaceDelegationMountState(space.mountProjectIds);
  const defaultResolvedMount =
    resolvedMounts.find((m) => m.mount.isDefault && !m.mount.missing) ??
    resolvedMounts.find((m) => !m.mount.missing) ??
    resolvedMounts[0] ??
    null;
  const effectiveMount =
    (selectedMountId ? resolvedMounts.find((m) => m.mount.id === selectedMountId) : undefined) ??
    defaultResolvedMount;
  const effectiveMountId = effectiveMount?.mount.id ?? null;

  const openTopic = (conversationId: SilanConversationId) => {
    rememberSilanRouteSelection({
      explicitEnvironmentId: search.environmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    void navigate({
      to: "/silan",
      search: {
        ...(search.environmentId ? { environmentId: search.environmentId } : {}),
        conversationId,
      },
    });
  };

  const openInboxForSpace = () => {
    void navigate({
      to: "/inbox",
      search: {
        ...(search.environmentId ? { environmentId: search.environmentId } : {}),
        space: space.id,
      },
    });
  };

  const handleCreateSpaceNote = async () => {
    if (!notesSupported) {
      void navigate({
        to: "/notes",
        search: silanEnvironmentSearch(search.environmentId),
      });
      return;
    }
    const newObjectId = `note_${randomUUID().replace(/-/gu, "").slice(0, 16)}` as SilanWorkObjectId;
    const noteTitle = `${space.title} · ${gt("Notes")}`;
    const outcome = await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [
          { action: "create", objectId: newObjectId, spaceId: space.id, title: noteTitle },
        ],
      },
    });
    if (outcome._tag === "Success") {
      notesQuery.refresh();
      void openSilanNote(navigate, {
        environmentId,
        explicitEnvironmentId: search.environmentId,
        pageId: newObjectId,
      });
    }
  };

  const handleLinkNote = async (page: SilanNotePage, targetSpaceId: typeof space.id | null) => {
    await setNoteSpace(page, targetSpaceId);
    notesQuery.refresh();
  };

  const focusSpaceComposer = () => {
    const el = document.querySelector<HTMLTextAreaElement>("[data-silan-composer-input]");
    el?.focus();
  };

  const tabs: ReadonlyArray<{ readonly id: SilanSpaceTab; readonly label: string }> = [
    { id: "overview", label: gt("Overview") },
    {
      id: "topics",
      label: spaceTopics.length > 0 ? `${gt("Topics")} · ${spaceTopics.length}` : gt("Topics"),
    },
    {
      id: "notes",
      label: spaceNotes.length > 0 ? `${gt("Notes")} · ${spaceNotes.length}` : gt("Notes"),
    },
    { id: "companions", label: gt("Bots & mounts") },
    ...(SILAN_SPACE_WORKFLOWS_ENABLED
      ? [{ id: "workflows" as const, label: gt("Workflows") }]
      : []),
  ];

  const renderCompanionsAndMounts = () => (
    <SpaceCompanionsAndMountsSection
      environmentId={environmentId}
      spaceId={space.id}
      spaceBots={spaceBots}
      availableBots={availableBots}
      resolvedMounts={resolvedMounts}
      mountSharingMap={mountSharingMap}
      onToggleSpaceBot={(botId: SilanBotId) => toggleSpaceBot(space.id, botId)}
      onOpenBotHub={(flow) =>
        navigateToSilanCompanion(
          router,
          { kind: "botHub", flow, spaceId: space.id },
          search.environmentId,
        )
      }
      onOpenBot={(botId) =>
        navigateToSilanCompanion(router, { kind: "bot", botId }, search.environmentId)
      }
      onOpenMountDialog={() => setMountDialogOpen(true)}
      onNavigateSpace={(targetSpaceId) =>
        void navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: targetSpaceId },
          ...(search.environmentId ? { search: { environmentId: search.environmentId } } : {}),
        })
      }
      onSetDefaultMount={(mountId) => void setDefaultSpaceMount(space.id, mountId)}
      onUnmount={(projectId) => void unmountFromSpace(space.id, projectId)}
    />
  );

  const credentialAttentionCount =
    spacePendingCredentialRequests.length +
    spaceCredentials.partition.expiringSoonCount +
    spaceCredentials.partition.expiredCount;
  const hasCredentialAttention =
    spacePendingCredentialRequests.length > 0 || spaceCredentials.partition.hasAttention;
  const spaceActiveCredentialNames = spaceCredentials.partition.spaceActive.map(
    (item) => item.credential.name,
  );

  const freshSpace = isFreshSilanSpace({
    topicCount: spaceTopics.length,
    noteCount: spaceNotes.length,
    mountCount: resolvedMounts.length,
    botCount: spaceBots.length,
    workCount: spaceWorks.length,
  });

  return (
    <>
      <SidebarInset
        aria-label={space.title}
        role="main"
        className="flex h-dvh min-h-0 flex-col overflow-hidden"
      >
        <WorkspacePageHeader electron={isElectron}>
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <span>
                <T>Space</T>
              </span>
              <span className="opacity-60">/</span>
              <span className="truncate font-medium text-foreground">{space.title}</span>
            </div>

            <div className="[-webkit-app-region:no-drag] flex shrink-0 items-center gap-1.5">
              {memorySupported ? (
                <SilanMemoryTopbarButton
                  environmentId={environmentId}
                  spaceId={space.id}
                  open={memoryOpen}
                  panelId={memoryPanelId}
                  onToggle={() => {
                    setMemoryOpen((prev) => {
                      const next = !prev;
                      if (next) setCredentialsOpen(false);
                      return next;
                    });
                  }}
                />
              ) : null}
              {spaceCredentials.available && hasCredentialAttention ? (
                <SilanSpaceCredentialsTopbarButton
                  open={credentialsOpen}
                  panelId={credentialsPanelId}
                  activeTotal={credentialAttentionCount}
                  hasAttention={true}
                  onToggle={() => {
                    setCredentialsOpen((prev) => {
                      const next = !prev;
                      if (next) setMemoryOpen(false);
                      return next;
                    });
                  }}
                />
              ) : null}
              <Menu>
                <MenuTrigger
                  render={
                    <Button size="icon-sm" variant="ghost" aria-label={gt("Space options")} />
                  }
                >
                  <EllipsisIcon className="size-4" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => setEditMetaOpen(true)}>
                    <PencilIcon className="size-3.5" />
                    <T>Edit name & goal…</T>
                  </MenuItem>
                  <MenuItem
                    onClick={() => void updateSpaceMeta(space.id, { pinned: !space.pinned })}
                  >
                    <PinIcon className="size-3.5" />
                    {space.pinned ? <T>Unpin space</T> : <T>Pin space</T>}
                  </MenuItem>
                  {spaceCredentials.available ? (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        onClick={() => {
                          setCredentialsOpen((prev) => {
                            const next = !prev;
                            if (next) setMemoryOpen(false);
                            return next;
                          });
                        }}
                      >
                        <KeyRoundIcon className="size-3.5" />
                        {credentialsOpen ? (
                          <T>Hide space credentials</T>
                        ) : (
                          <T>View space credentials</T>
                        )}
                      </MenuItem>
                      <MenuItem onClick={openCredentialsVault}>
                        <ArrowUpRightIcon className="size-3.5" />
                        <T>Manage in vault</T>
                      </MenuItem>
                    </>
                  ) : null}
                </MenuPopup>
              </Menu>
            </div>
          </div>
        </WorkspacePageHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="px-5 pt-5 pb-8 sm:px-10 sm:pt-7 sm:pb-10 lg:px-14">
            <div className="mx-auto w-full max-w-160 space-y-6">
              <SilanSpaceHeaderAndProgress
                hideProgress={freshSpace}
                space={space}
                spaceRingState={spaceRingState}
                onUpdateGoal={async (id, goal) => {
                  await updateSpaceMeta(id, { goal });
                }}
                onSetStatus={async (id, status) => {
                  await setSpaceStatus(id, status);
                }}
                onSaveProgress={async (id, draft) => {
                  await updateSpaceProgress(id, draft);
                }}
              />

              {resolvedMounts.length > 0 ? (
                <SilanSpaceMountStrip
                  environmentId={environmentId}
                  resolvedMounts={resolvedMounts}
                  onOpenMountDialog={() => setMountDialogOpen(true)}
                />
              ) : null}

              {spaceCredentials.available ? (
                <SpaceCredentialsSummaryRow
                  spaceDedicatedCount={spaceCredentials.partition.spaceActive.length}
                  spaceCredentialNames={spaceActiveCredentialNames}
                  expiringSoonCount={
                    spaceCredentials.partition.expiringSoonCount +
                    spaceCredentials.partition.expiredCount
                  }
                  pendingRequestCount={spacePendingCredentialRequests.length}
                  onOpenCredentials={() => setCredentialsOpen(true)}
                  onOpenPendingRequests={() => setCredentialsOpen(true)}
                />
              ) : null}

              {freshSpace ? (
                <SilanSpaceStarterCard
                  onStartTopic={focusSpaceComposer}
                  onCreateNote={() => void handleCreateSpaceNote()}
                  onMountFolder={() => setMountDialogOpen(true)}
                />
              ) : null}

              <nav
                hidden={freshSpace}
                aria-label={gt("Space sections")}
                data-silan-space-tabs=""
                data-h-scroll-fade=""
                className="flex items-center gap-4 overflow-x-auto border-b border-border/65 text-xs whitespace-nowrap sm:gap-5"
              >
                {tabs.map((tabItem) => {
                  const selected = activeTab === tabItem.id;
                  return (
                    <button
                      key={tabItem.id}
                      type="button"
                      onClick={() => setActiveTab(tabItem.id)}
                      className={cn(
                        "-mb-px shrink-0 cursor-pointer border-b-2 pb-2.5 transition-colors",
                        selected
                          ? "border-foreground font-medium text-foreground"
                          : "border-transparent font-normal text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {tabItem.label}
                    </button>
                  );
                })}
              </nav>

              {freshSpace ? null : activeTab === "overview" ? (
                <div className="space-y-7">
                  {workSupported && spaceWorks.length > 0 ? (
                    <>
                      <SilanSpaceCommandMetrics metrics={commandMetrics} />

                      <SilanSpaceGitTopology
                        environmentId={environmentId}
                        mounts={topologyMounts}
                        works={spaceWorks}
                        runningValidationWorkIds={runningValidationWorkIds}
                        nowMs={shellNow.getTime()}
                        selectedFilterKey={selectedTopologyFilterKey}
                        onSelectFilterKey={(nextKey) => {
                          setSelectedTopologyFilterKey(nextKey);
                          setFocusedTopologyWorkId(null);
                        }}
                        onReviewWork={(workId) => {
                          setSelectedTopologyFilterKey(workId);
                          setFocusedTopologyWorkId(workId);
                        }}
                        onWorksChanged={() => spaceWorksQuery.refresh()}
                      />

                      <SilanSpaceLiveWorksSection
                        environmentId={environmentId}
                        spaceId={space.id}
                        partition={liveWorksPartition}
                        botsById={botsById}
                        selectedTopologyFilterKey={selectedTopologyFilterKey}
                        focusedWorkId={focusedTopologyWorkId}
                        onClearTopologyFilter={() => {
                          setSelectedTopologyFilterKey(null);
                          setFocusedTopologyWorkId(null);
                        }}
                        onOpenTopic={openTopic}
                        onOpenInboxForSpace={openInboxForSpace}
                        onWorksChanged={() => spaceWorksQuery.refresh()}
                        truncation={resolveSilanListTruncation({
                          shown: spaceWorksQuery.data?.works.length ?? 0,
                          hasMore: spaceWorksQuery.data?.hasMore,
                          totalCount: spaceWorksQuery.data?.totalCount,
                        })}
                      />
                    </>
                  ) : null}

                  <div className="grid grid-cols-1 items-start gap-7 md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
                    <div className="min-w-0 space-y-6">
                      <SpaceTopicsSection
                        spaceId={space.id}
                        spaceTopics={spaceTopics}
                        looseTopics={looseTopics}
                        limit={5}
                        onFocusComposer={focusSpaceComposer}
                        onOpenTopic={openTopic}
                        onAssignConversation={(convId, targetSpaceId) =>
                          void assignConversationToSpace(convId, targetSpaceId)
                        }
                      />
                      {renderCompanionsAndMounts()}
                    </div>

                    <div className="min-w-0 space-y-6">
                      <SpaceNotesSection
                        spaceId={space.id}
                        spaceNotes={spaceNotes}
                        unlinkedNotes={unlinkedNotes}
                        limit={8}
                        onCreateNote={() => void handleCreateSpaceNote()}
                        onOpenNote={(pageId) =>
                          void openSilanNote(navigate, {
                            environmentId,
                            explicitEnvironmentId: search.environmentId,
                            pageId,
                          })
                        }
                        onLinkNote={(page, targetSpaceId) =>
                          void handleLinkNote(page, targetSpaceId)
                        }
                      />
                    </div>
                  </div>
                </div>
              ) : activeTab === "topics" ? (
                <SpaceTopicsSection
                  spaceId={space.id}
                  spaceTopics={spaceTopics}
                  looseTopics={looseTopics}
                  onFocusComposer={focusSpaceComposer}
                  onOpenTopic={openTopic}
                  onAssignConversation={(convId, targetSpaceId) =>
                    void assignConversationToSpace(convId, targetSpaceId)
                  }
                />
              ) : activeTab === "notes" ? (
                <SpaceNotesSection
                  spaceId={space.id}
                  spaceNotes={spaceNotes}
                  unlinkedNotes={unlinkedNotes}
                  onCreateNote={() => void handleCreateSpaceNote()}
                  onOpenNote={(pageId) =>
                    void openSilanNote(navigate, {
                      environmentId,
                      explicitEnvironmentId: search.environmentId,
                      pageId,
                    })
                  }
                  onLinkNote={(page, targetSpaceId) => void handleLinkNote(page, targetSpaceId)}
                />
              ) : activeTab === "companions" ? (
                renderCompanionsAndMounts()
              ) : SILAN_SPACE_WORKFLOWS_ENABLED ? (
                <SpaceWorkflowsSection workflows={space.workflows} />
              ) : null}
            </div>
          </div>
        </ScrollArea>

        <div
          data-silan-space-composer-bar=""
          className="shrink-0 bg-background px-5 pt-1.5 pb-4 sm:px-10 sm:pt-2 sm:pb-5 lg:px-14"
        >
          <div className="mx-auto w-full max-w-160">
            <SilanComposer
              environmentId={environmentId}
              explicitEnvironmentId={search.environmentId}
              conversationId={null}
              draftSpaceId={space.id}
              draftMountId={
                effectiveMount && !effectiveMount.mount.missing ? effectiveMount.mount.id : null
              }
              conversation={null}
              modelConfigured={selection.status === "ready" && selection.modelConfigured}
              noteReference={null}
              notes={allNotes}
              memories={allMemories}
              onOpenNotes={() =>
                void navigate({
                  to: "/notes",
                  search: silanEnvironmentSearch(search.environmentId),
                })
              }
              onNewTopic={focusSpaceComposer}
              canSave={canSaveMessage}
              onCreated={async (createdId) => {
                openTopic(createdId);
              }}
              onConflict={() => {}}
              onDenied={() => {}}
              pinEnvironment={async () => {}}
              trailingStartSlot={
                delegationMountState.kind === "multiple" ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          data-silan-pill-chip=""
                          aria-label={gt("Target mount: {mount}", {
                            mount: effectiveMount?.title ?? gt("Choose mount"),
                          })}
                        />
                      }
                    >
                      <FolderGit2Icon aria-hidden="true" className="size-3.5 shrink-0" />
                      <span className="max-w-14 truncate sm:max-w-28">
                        {effectiveMount?.title ?? gt("Choose mount")}
                      </span>
                      <ChevronDownIcon aria-hidden="true" className="size-3 opacity-70" />
                    </MenuTrigger>
                    <MenuPopup align="end" side="top">
                      {resolvedMounts.map((m) => (
                        <MenuItem key={m.mount.id} onClick={() => setSelectedMountId(m.mount.id)}>
                          <span>{m.title}</span>
                          {m.mount.id === effectiveMountId ? (
                            <CheckIcon className="ms-auto size-3.5" />
                          ) : null}
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : undefined
              }
            />
          </div>
        </div>

        {mountDialogOpen ? (
          <SilanSpaceMountDialog
            open={mountDialogOpen}
            onOpenChange={setMountDialogOpen}
            environmentId={environmentId}
            spaceId={space.id}
            spaceTitle={space.title}
            currentMountProjectIds={space.mountProjectIds}
            mountableProjects={mountableProjects}
            mountSharingMap={mountSharingMap}
            onSaveMounts={(nextIds) => setSpaceMounts(space.id, nextIds)}
            onCreateAndAttachLocalMount={(input) => createAndAttachLocalMount(space.id, input)}
          />
        ) : null}

        {editMetaOpen ? (
          <SilanCreateSpaceDialog
            mode="edit"
            open={editMetaOpen}
            onOpenChange={setEditMetaOpen}
            environmentId={environmentId}
            initialTitle={space.title}
            initialGoal={space.goal}
            initialMountProjectIds={space.mountProjectIds}
            mountableProjects={mountableProjects}
            mountSharingMap={mountSharingMap}
            onSubmit={async (values) => {
              const metaOutcome = await updateSpaceMeta(space.id, {
                title: values.title,
                goal: values.goal,
              });
              if (!metaOutcome.ok) return metaOutcome;
              const mountsOutcome = await setSpaceMounts(space.id, values.mountProjectIds);
              if (!mountsOutcome.ok) return mountsOutcome;
              for (const localMount of values.localMounts) {
                const localOutcome = await createAndAttachLocalMount(space.id, localMount);
                if (!localOutcome.ok) return localOutcome;
              }
              return { ok: true };
            }}
          />
        ) : null}
      </SidebarInset>

      {memorySupported ? (
        <SilanMemoryDrawer
          open={memoryOpen}
          onClose={() => setMemoryOpen(false)}
          panelId={memoryPanelId}
          environmentId={environmentId}
          explicitEnvironmentId={search.environmentId}
          spaceId={space.id}
          spaceTitle={space.title}
          background={background}
        />
      ) : null}

      {spaceCredentials.available ? (
        <SilanSpaceCredentialsPanel
          open={credentialsOpen}
          onClose={() => setCredentialsOpen(false)}
          panelId={credentialsPanelId}
          environmentId={environmentId}
          spaceId={space.id}
          spaces={spaces.map((item) => ({ id: item.id, title: item.title }))}
          botRoster={botRoster}
          environmentWorks={spaceWorks}
          pendingRequests={spacePendingCredentialRequests}
          allCredentials={spaceCredentials.credentials}
          background={background}
          isLoading={spaceCredentials.isLoading}
          isError={spaceCredentials.isError}
          partition={spaceCredentials.partition}
          nowMs={spaceCredentials.nowMs}
          onRefresh={spaceCredentials.refresh}
          onOpenVault={openCredentialsVault}
        />
      ) : null}
    </>
  );
}
