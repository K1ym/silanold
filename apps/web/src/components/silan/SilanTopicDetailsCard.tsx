import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerOverride,
  SilanBotRunnerScope,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMessageId,
  type SilanSpaceId,
  type SilanSpaceMountId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { SilanCommandId, type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useState, type MouseEvent, type RefObject } from "react";

import { useDiffPanelStore } from "../../diffPanelStore";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { type SilanWorkSubtab, useRightPanelStore } from "../../rightPanelStore";
import {
  extractBotCommandErrorMessage,
  isBotProviderUnavailableFailure,
  silanBots,
} from "../../silan/bots/botOperations";
import { formatBotRunnerKey } from "../../silan/bots/botState.logic";
import {
  describeBotRunnerUnavailable,
  type BotRunnerUnavailableNotice,
} from "../../silan/bots/SilanBotAvatar";
import { CreateGroupDialog } from "../../silan/bots/SilanGroupPage";
import { topicCandidateMemoryParams } from "../../silan/chat/state";
import { projectSilanArtifacts } from "../../silan/chat/stream/silanArtifactCard.logic";
import type { WorkAvatarState } from "../../silan/chat/thinking/WorkApproval.logic";
import { rememberSilanRouteSelection } from "../../silan/shell/silanShellState";
import {
  resolveSilanConversationMount,
  SilanCreateSpaceDialog,
  useSilanSpacesState,
} from "../../silan/spaces";
import { useEnvironmentQuery } from "../../state/query";
import {
  primaryServerKeybindingsAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { resolveChangesTotals } from "../GitActionsControl.logic";
import type { PopoverCreateHandle } from "../ui/popover";
import {
  DEFAULT_SILAN_TOPIC_DETAILS_VISIBILITY,
  SILAN_TOPIC_DETAILS_ITEMS_STORAGE_KEY,
  resolveSilanTopicMemories,
  summarizeSilanTopicUsage,
  toggleSilanTopicDetailsItem,
} from "./SilanRightPanel.logic";
import {
  TopicBotsAndUsageSection,
  TopicDetailsContextMenu,
} from "./topicDetails/TopicBotsAndUsageSection";
import {
  buildTopicContextWindowBreakdown,
  buildTopicMountSelectorOptions,
} from "./topicDetails/topicContextAndMounts.logic";
import { TopicDeliverablesSection } from "./topicDetails/TopicDeliverablesSection";
import {
  TopicKnowledgeSection,
  type TopicMemoryPauseEntry,
} from "./topicDetails/TopicKnowledgeSection";
import { TopicSpaceAndGitSection } from "./topicDetails/TopicSpaceAndGitSection";

const TopicDetailsVisibilitySchema = Schema.Struct({
  workspace: Schema.Boolean,
  // Added after v1 shipped; stored preferences without it keep the section visible.
  deliverables: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  understanding: Schema.Boolean,
  memoriesAndNotes: Schema.Boolean,
  bots: Schema.Boolean,
  usage: Schema.Boolean,
});

const emptyRuns = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());

const topicRunTextsAtomFamily = Atom.family((key: string) => {
  const [environmentId, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
  return Atom.make((get) => {
    const runsAtom = silan.runs(environmentId)(conversationId);
    const runsMap = runsAtom ? get(runsAtom) : new Map<SilanMessageId, SilanRunSummary>();
    const texts: string[] = [];
    for (const run of runsMap.values()) {
      const text = get(silan.runText(environmentId)(conversationId)(run.id));
      if (text) texts.push(text);
    }
    return texts.join("\n");
  });
});

export interface TopicBotSummary {
  readonly botId: SilanBotId;
  readonly name: string;
  readonly headline: string;
  readonly state: WorkAvatarState;
  readonly avatar: SilanCompanionAvatarInput;
}

export function SilanTopicDetailsCard({
  hostRef,
  anchor,
  handle,
  forcePopover = false,
  environmentId,
  explicitEnvironmentId,
  conversationId,
  conversationSpaceId,
  conversationMountId,
  conversationTitle,
  editable,
  messages,
  works,
  notes,
  memories,
  pinnedNoteId,
  topicBots,
  allBots,
  runnerOverrides,
  activeGroup,
  understandingSupported,
  onOpenNoteInPanel,
  onOpenWorkInPanel,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly anchor: RefObject<Element | null>;
  readonly handle: ReturnType<typeof PopoverCreateHandle>;
  readonly forcePopover?: boolean | undefined;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId;
  readonly conversationSpaceId: SilanSpaceId | null;
  readonly conversationMountId?: SilanSpaceMountId | null | undefined;
  readonly conversationTitle?: string | null | undefined;
  readonly editable: boolean;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly pinnedNoteId: SilanWorkObjectId | null;
  readonly topicBots: ReadonlyArray<TopicBotSummary>;
  readonly allBots: ReadonlyArray<SilanBotRosterEntry>;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly activeGroup: SilanBotGroup | null;
  readonly understandingSupported: boolean;
  readonly onOpenNoteInPanel: (pageId: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const rawProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const setBotRunnerOverride = useAtomCommand(silanBots.setBotRunnerOverride, {
    reportFailure: false,
  });
  const [updatingBotRunnerId, setUpdatingBotRunnerId] = useState<SilanBotId | null>(null);
  const [botRunnerError, setBotRunnerError] = useState<string | null>(null);
  const [botRunnerUnavailableError, setBotRunnerUnavailableError] =
    useState<BotRunnerUnavailableNotice | null>(null);
  const availableEditors = serverConfig?.availableEditors ?? [];
  const { spaces, mountableProjects, mountSharingMap, assignConversationToSpace, createSpace } =
    useSilanSpacesState(environmentId);

  const [visibility, setVisibility] = useLocalStorage(
    SILAN_TOPIC_DETAILS_ITEMS_STORAGE_KEY,
    DEFAULT_SILAN_TOPIC_DETAILS_VISIBILITY,
    TopicDetailsVisibilitySchema,
  );
  const [contextMenuPoint, setContextMenuPoint] = useState<{ x: number; y: number } | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);

  const topicSpace = conversationSpaceId
    ? (spaces.find((sp) => sp.id === conversationSpaceId) ?? null)
    : null;
  const candidateSpaces = spaces.filter(
    (sp) =>
      (sp.status === "active" || sp.status === "paused") && sp.id !== (conversationSpaceId ?? null),
  );
  const defaultMount = resolveSilanConversationMount(topicSpace?.mounts, conversationMountId);
  const workWithThread = works.find((work) => work.delegation?.threadId !== undefined) ?? null;
  const gitThreadRef = workWithThread?.delegation?.threadId
    ? scopeThreadRef(environmentId, workWithThread.delegation.threadId)
    : null;
  const worktreeCwd =
    workWithThread?.resource.kind === "projectWorktree" ? workWithThread.resource.directory : null;
  const gitCwd = worktreeCwd ?? defaultMount?.workspaceRoot ?? null;
  const gitStatusQuery = useEnvironmentQuery(
    gitCwd !== null ? vcsEnvironment.status({ environmentId, input: { cwd: gitCwd } }) : null,
  );
  const isGitRepo = gitStatusQuery.data?.isRepo === true;
  const branchName =
    gitStatusQuery.data?.refName ??
    (workWithThread?.resource.kind === "projectWorktree" ? workWithThread.resource.branch : null);
  const mountDisplayTitle = defaultMount?.label ?? defaultMount?.repoTitle ?? null;

  const canMutateMemory = useAtomValue(silan.mutateMemoryEntry.permissionAtom(environmentId));
  const mutateMemoryEntry = useAtomCommand(silan.mutateMemoryEntry, { reportFailure: false });
  const canSetConversationSpace = useAtomValue(
    silan.setConversationSpace.permissionAtom(environmentId),
  );
  const setConversationSpace = useAtomCommand(silan.setConversationSpace, {
    reportFailure: false,
  });
  const silanState = useAtomValue(silan.stateAtom(environmentId));
  const [switchingMountId, setSwitchingMountId] = useState<SilanSpaceMountId | null>(null);
  const [mountSwitchError, setMountSwitchError] = useState<string | null>(null);

  const mountOptions = buildTopicMountSelectorOptions(
    topicSpace?.mounts,
    conversationMountId ?? defaultMount?.id ?? null,
  );

  const handleSelectMount = async (mountId: SilanSpaceMountId) => {
    if (!topicSpace || !editable || !canSetConversationSpace || switchingMountId !== null) return;
    const expectedRevision =
      silanState.details.get(conversationId)?.conversation?.revision ??
      silanState.conversations.find((item) => item.id === conversationId)?.revision ??
      null;
    if (expectedRevision === null) return;

    setSwitchingMountId(mountId);
    setMountSwitchError(null);
    const result = await setConversationSpace({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId,
        expectedRevision,
        spaceId: topicSpace.id,
        mountId,
      },
    });
    setSwitchingMountId(null);
    if (result._tag !== "Success") {
      setMountSwitchError(gt("Could not switch target mount. Try again."));
    }
  };

  const activeUnderstandings = memories.filter((entry) => {
    if (entry.status !== "active" || entry.kind !== "preference" || entry.ruleKey) {
      return false;
    }
    switch (entry.scope.kind) {
      case "global":
        return true;
      case "space":
        return conversationSpaceId !== null && entry.scope.spaceId === conversationSpaceId;
      case "conversation":
        return entry.scope.conversationId === conversationId;
      case "bot":
      case "botInSpace":
        return false;
    }
  });
  const primaryUnderstanding = activeUnderstandings[0] ?? null;

  const [editingUnderstanding, setEditingUnderstanding] = useState(false);
  const [understandingDraft, setUnderstandingDraft] = useState("");
  const [savingUnderstanding, setSavingUnderstanding] = useState(false);
  const [understandingError, setUnderstandingError] = useState<string | null>(null);
  const [gitActionsOpen, setGitActionsOpen] = useState(false);
  const gitChanges = resolveChangesTotals(gitStatusQuery.data);

  const handleSaveUnderstanding = async () => {
    const trimmed = understandingDraft.trim();
    if (!trimmed || savingUnderstanding) return;
    setSavingUnderstanding(true);
    setUnderstandingError(null);
    const result = await mutateMemoryEntry({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: primaryUnderstanding
          ? {
              action: "revise",
              memoryId: primaryUnderstanding.id,
              expectedRevision: primaryUnderstanding.revision,
              body: trimmed,
            }
          : {
              action: "record",
              scope: {
                kind: "conversation",
                conversationId,
                ...(conversationSpaceId ? { spaceId: conversationSpaceId } : {}),
              },
              kind: "preference",
              body: trimmed,
            },
      },
    });
    setSavingUnderstanding(false);
    if (result._tag === "Failure") {
      setUnderstandingError(gt("Could not update understanding."));
      return;
    }
    setEditingUnderstanding(false);
  };

  const runsMap = useAtomValue(silan.runs(environmentId)(conversationId) ?? emptyRuns);
  const runs = [...runsMap.values()];
  const runTextsJoined = useAtomValue(
    topicRunTextsAtomFamily(JSON.stringify([environmentId, conversationId])),
  );

  const [memoryPauseMap, setMemoryPauseMap] = useState<
    ReadonlyMap<SilanMemoryEntry["id"], TopicMemoryPauseEntry>
  >(() => new Map());

  const combinedText = [...messages.map((msg) => msg.content), runTextsJoined].join("\n");
  const topicMemories = resolveSilanTopicMemories({
    runs,
    memories,
    conversationId,
    retainedPausedMemoryIds: new Set(memoryPauseMap.keys()),
  });

  const referencedNoteIds = new Set<SilanWorkObjectId>();
  if (pinnedNoteId) referencedNoteIds.add(pinnedNoteId);
  for (const msg of messages) {
    if (msg.clientMetadata?.noteReference?.objectId) {
      referencedNoteIds.add(msg.clientMetadata.noteReference.objectId);
    }
  }
  for (const run of runs) {
    for (const act of run.activity ?? []) {
      if (act.kind === "note") referencedNoteIds.add(act.objectId);
    }
    for (const use of run.memoryUses ?? []) {
      if (use.noteObjectId !== undefined) referencedNoteIds.add(use.noteObjectId);
    }
  }
  for (const page of notes) {
    const title = page.title.trim();
    if (title && (combinedText.includes(`《${title}》`) || combinedText.includes(`@${title}`))) {
      referencedNoteIds.add(page.id);
    }
  }
  const topicNotes = notes.filter((page) => referencedNoteIds.has(page.id));
  const topicArtifacts = projectSilanArtifacts(works);

  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const candidateMemoriesQuery = useEnvironmentQuery(
    memorySupported
      ? silan.memoryEntriesAtom(environmentId, topicCandidateMemoryParams(conversationId))
      : null,
  );
  const candidateMemoryCount = candidateMemoriesQuery.data?.entries.length ?? 0;

  const closePopover = () => {
    useRightPanelStore.getState().setThreadPanelOpen(hostRef, "popover", false);
  };
  const openWorkFromCard = (work: SilanWork) => {
    closePopover();
    onOpenWorkInPanel(work, "diff");
  };
  const openNoteFromCard = (pageId: SilanWorkObjectId, title?: string) => {
    closePopover();
    onOpenNoteInPanel(pageId, title);
  };
  const openDeliverablesPanel = () => {
    const newest = topicArtifacts[0];
    if (newest) {
      openWorkFromCard(newest.work);
      return;
    }
    const firstNote = topicNotes[0];
    if (firstNote) openNoteFromCard(firstNote.id, firstNote.title.trim() || undefined);
  };
  const openMemoryPanel = () => {
    closePopover();
    useRightPanelStore.getState().openSilanMemoryPanel(hostRef, {
      spaceId: conversationSpaceId,
      conversationId,
    });
  };

  const botNameById = new Map(allBots.map((bot) => [bot.id, bot.name] as const));
  const usageSummary = summarizeSilanTopicUsage({
    runs,
    works,
    botNameById,
  });

  const latestObservedInputTokens = (() => {
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const inputTokens = runs[index]?.usage?.inputTokens;
      if (typeof inputTokens === "number" && Number.isFinite(inputTokens) && inputTokens > 0) {
        return inputTokens;
      }
    }
    return null;
  })();

  const silanModelSettings = serverConfig?.settings.silanModel ?? null;
  const contextWindowBreakdown = buildTopicContextWindowBreakdown({
    configuredContextWindow: usageSummary.contextWindow?.maxTokens ?? null,
    modelId: silanModelSettings?.model ?? null,
    observedInputTokens: latestObservedInputTokens,
    messageTexts: messages.map((entry) => entry.content),
    memoryTexts: [
      ...activeUnderstandings.map((entry) => entry.body),
      ...topicMemories.map((entry) => entry.text),
    ],
    ledgerTexts: [
      ...(topicSpace ? [topicSpace.title, topicSpace.goal, topicSpace.progress.whereWeAre] : []),
      ...works.map(
        (work) => `${work.title} ${work.goal} ${work.delegation?.result?.finalMessage ?? ""}`,
      ),
      ...topicNotes.map((note) => note.title),
    ],
    hasBoundSpace: topicSpace !== null,
  });

  const handlePauseMemory = async (memory: SilanMemoryEntry) => {
    if (!canMutateMemory) return;
    const existing = memoryPauseMap.get(memory.id);
    if (existing?.pending) return;
    const isPaused = existing?.paused ?? memory.status === "paused";
    const action = isPaused ? "resume" : "pause";
    const expectedRevision = SilanRevision.make(Math.max(memory.revision, existing?.revision ?? 0));
    setMemoryPauseMap((prev) =>
      new Map(prev).set(memory.id, {
        paused: isPaused,
        pending: true,
        revision: expectedRevision,
      }),
    );
    const result = await mutateMemoryEntry({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action,
          memoryId: memory.id,
          expectedRevision,
        },
      },
    });
    if (result._tag === "Success") {
      setMemoryPauseMap((prev) =>
        new Map(prev).set(memory.id, {
          paused: action === "pause",
          pending: false,
          revision: result.value.entry?.revision ?? SilanRevision.make(expectedRevision + 1),
        }),
      );
      return;
    }
    setMemoryPauseMap((prev) =>
      new Map(prev).set(memory.id, {
        paused: isPaused,
        pending: false,
        revision: expectedRevision,
      }),
    );
  };

  const handleOpenGitChanges = () => {
    if (workWithThread) {
      onOpenWorkInPanel(workWithThread);
      return;
    }
    if (gitThreadRef) {
      useDiffPanelStore.getState().selectGitScope(gitThreadRef, "branch");
      useRightPanelStore.getState().open(hostRef, "diff");
    }
  };

  const rememberSelection = () => {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
  };

  const handleCardContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (
      event.target instanceof Element &&
      event.target.closest("input, textarea, [contenteditable='true']")
    ) {
      return;
    }
    event.preventDefault();
    setContextMenuPoint({ x: event.clientX, y: event.clientY });
  };

  const handleSetTopicBotRunnerOverride = async (
    botId: SilanBotId,
    scope: SilanBotRunnerScope,
    nextRunner: SilanBotRunner | null,
  ) => {
    if (updatingBotRunnerId !== null) return;
    setUpdatingBotRunnerId(botId);
    setBotRunnerError(null);
    setBotRunnerUnavailableError(null);
    const result = await setBotRunnerOverride({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        scope,
        botId,
        runner: nextRunner,
      },
    });
    setUpdatingBotRunnerId(null);
    if (nextRunner !== null && isBotProviderUnavailableFailure(result)) {
      setBotRunnerUnavailableError(describeBotRunnerUnavailable(nextRunner, providerEntries, gt));
      return;
    }
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setBotRunnerError(err);
    }
  };

  const allBotsById = new Map(allBots.map((bot) => [bot.id, bot] as const));
  const topicOverrideSignature = (runnerOverrides ?? [])
    .filter(
      (item) =>
        (item.scope.kind === "conversation" && item.scope.conversationId === conversationId) ||
        (activeGroup !== null &&
          item.scope.kind === "group" &&
          item.scope.groupId === activeGroup.id),
    )
    .map((item) => `${item.botId}:${formatBotRunnerKey(item.runner)}`)
    .join(",");

  const contentKey = [
    conversationId,
    topicSpace?.id ?? "loose",
    defaultMount?.id ?? "no-mount",
    branchName ?? "no-branch",
    editingUnderstanding ? "edit-u" : (primaryUnderstanding?.id ?? "no-u"),
    topicMemories.length,
    topicNotes.length,
    topicArtifacts.length,
    candidateMemoryCount,
    topicBots.length,
    usageSummary.totalRuns,
    contextWindowBreakdown.totalUsedTokens,
    topicOverrideSignature,
    Object.values(visibility).map(Number).join(""),
  ].join(":");

  const activeBotsForGroup = allBots.filter((bot) => bot.lifecycle === "active");

  return (
    <>
      <ThreadDetailsCard
        threadRef={hostRef}
        anchor={anchor}
        handle={handle}
        forcePopover={forcePopover}
        contentKey={contentKey}
        onContextMenu={handleCardContextMenu}
      >
        {() => (
          <div data-testid="silan-topic-details-card">
            {visibility.workspace ? (
              <TopicSpaceAndGitSection
                environmentId={environmentId}
                explicitEnvironmentId={explicitEnvironmentId}
                editable={editable && canSetConversationSpace}
                topicSpace={topicSpace}
                candidateSpaces={candidateSpaces}
                mountOptions={mountOptions}
                switchingMountId={switchingMountId}
                mountSwitchError={mountSwitchError}
                mountDisplayTitle={mountDisplayTitle}
                branchName={branchName}
                gitCwd={gitCwd}
                isGitRepo={isGitRepo}
                gitThreadRef={gitThreadRef}
                gitChanges={gitChanges}
                gitActionsOpen={gitActionsOpen}
                keybindings={keybindings}
                availableEditors={availableEditors}
                onToggleGitActions={() => {
                  if (gitCwd) setGitActionsOpen((prev) => !prev);
                }}
                onOpenGitChanges={handleOpenGitChanges}
                onAssignSpace={(spaceId) => void assignConversationToSpace(conversationId, spaceId)}
                onSelectMount={(mountId) => void handleSelectMount(mountId)}
                onOpenCreateSpace={() => setCreateSpaceOpen(true)}
                onRememberSelection={rememberSelection}
              />
            ) : null}

            {visibility.deliverables ? (
              <TopicDeliverablesSection
                artifacts={topicArtifacts}
                notes={topicNotes}
                onOpenWork={openWorkFromCard}
                onOpenNote={openNoteFromCard}
                onOpenPanel={openDeliverablesPanel}
              />
            ) : null}

            <TopicKnowledgeSection
              explicitEnvironmentId={explicitEnvironmentId}
              showUnderstanding={visibility.understanding && understandingSupported}
              showMemoriesAndNotes={visibility.memoriesAndNotes}
              editable={editable}
              canMutateMemory={canMutateMemory}
              activeUnderstandingCount={activeUnderstandings.length}
              primaryUnderstanding={primaryUnderstanding}
              editingUnderstanding={editingUnderstanding}
              understandingDraft={understandingDraft}
              savingUnderstanding={savingUnderstanding}
              understandingError={understandingError}
              onStartEditUnderstanding={() => {
                setUnderstandingDraft(primaryUnderstanding?.body ?? "");
                setUnderstandingError(null);
                setEditingUnderstanding(true);
              }}
              onCancelEditUnderstanding={() => setEditingUnderstanding(false)}
              onChangeUnderstandingDraft={setUnderstandingDraft}
              onSaveUnderstanding={() => void handleSaveUnderstanding()}
              topicMemories={topicMemories}
              candidateMemoryCount={candidateMemoryCount}
              topicNotes={visibility.deliverables ? [] : topicNotes.slice(0, 4)}
              memoryPauseMap={memoryPauseMap}
              onPauseMemory={(memory) => void handlePauseMemory(memory)}
              onOpenNoteInPanel={openNoteFromCard}
              onOpenMemoryPanel={openMemoryPanel}
            />

            <TopicBotsAndUsageSection
              environmentId={environmentId}
              conversationId={conversationId}
              showBots={visibility.bots}
              showUsage={visibility.usage}
              hasActiveBotsForGroup={activeBotsForGroup.length > 0}
              activeGroup={activeGroup}
              topicBots={topicBots}
              allBotsById={allBotsById}
              runnerOverrides={runnerOverrides}
              providerEntries={providerEntries}
              updatingBotRunnerId={updatingBotRunnerId}
              botRunnerError={botRunnerError}
              botRunnerUnavailableError={botRunnerUnavailableError}
              usageSummary={usageSummary}
              contextWindowBreakdown={contextWindowBreakdown}
              silanModelLabel={silanModelSettings?.model ?? null}
              onOpenCreateGroup={() => setCreateGroupOpen(true)}
              onSetBotRunnerOverride={(botId, scope, nextRunner) =>
                void handleSetTopicBotRunnerOverride(botId, scope, nextRunner)
              }
              onRememberSelection={rememberSelection}
            />
          </div>
        )}
      </ThreadDetailsCard>

      <TopicDetailsContextMenu
        point={contextMenuPoint}
        visibility={visibility}
        onClose={() => setContextMenuPoint(null)}
        onToggleItem={(item) => setVisibility((curr) => toggleSilanTopicDetailsItem(curr, item))}
      />

      {createGroupOpen ? (
        <CreateGroupDialog
          open={createGroupOpen}
          onOpenChange={setCreateGroupOpen}
          environmentId={environmentId}
          bots={activeBotsForGroup}
          initialSpaceId={topicSpace?.id ?? null}
          initialProjectId={defaultMount?.projectId ?? null}
        />
      ) : null}

      {createSpaceOpen ? (
        <SilanCreateSpaceDialog
          open={createSpaceOpen}
          onOpenChange={setCreateSpaceOpen}
          initialTitle={conversationTitle ?? ""}
          mountableProjects={mountableProjects}
          mountSharingMap={mountSharingMap}
          onSubmit={(values) =>
            createSpace({
              title: values.title,
              goal: values.goal,
              conversationIds: [conversationId],
              mountProjectIds: values.mountProjectIds,
              localMounts: values.localMounts,
            })
          }
        />
      ) : null}
    </>
  );
}
