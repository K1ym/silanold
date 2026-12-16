import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type SilanConversation as Conversation,
  type SilanConversationId,
  type SilanSpaceId,
  type SilanSpaceMountId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { isSilanRunRetryable } from "@t3tools/contracts/silan/protocol";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useContext, useEffect, useRef, useState } from "react";
import { useClientSettings } from "../../../hooks/useSettings";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { cn, randomUUID } from "../../../lib/utils";
import { useRightPanelStore } from "../../../rightPanelStore";
import { serverEnvironment } from "../../../state/server";
import { silan, silanDrafts } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  SilanComposerModelEffortPills,
  type SilanComposerPopoverKind,
} from "../../../components/silan/SilanComposerPillControls";
import {
  applyComposerEffortSelection,
  applyComposerModelSelection,
  applyNonVisionFallbackModelSelection,
  buildSilanComposerModelChoices,
  buildSilanModelSettingsWriteWithFavorites,
  findFallbackVisionModel,
  isKnownNonVisionSilanModel,
  isSilanComposerExpanded,
  readRecentSilanModels,
  recordRecentSilanModel,
  resolveEffectiveComposerSelection,
  toggleFavoriteSilanModel,
  type SilanComposerOverrideState,
} from "../../../components/silan/silanComposerPill.logic";
import { SilanQueueCloud } from "../../../components/silan/SilanQueueCloud";
import { mergeWithdrawnQueueItemIntoDraft } from "../../../components/silan/silanQueueCloud.logic";
import { useSilanQueueStore } from "../../../components/silan/silanQueueStore";
import {
  resolveSilanPendingDisplay,
  silanComposerAction,
} from "../../../components/silan/SilanConversation.logic";
import { useComposerAttachments } from "../attachments/useComposerAttachments";
import { ComposerMentionPopover } from "../attachments/ComposerMentionPopover";
import { useComposerMentions } from "../attachments/useComposerMentions";
import { silanSettingsSearch } from "../../shell/silanSearch";
import { SilanComposerSecretBar } from "../credentials/SilanComposerSecretBar";
import { noRun } from "../state";
import type { SilanOptimisticUserMessage } from "../types";
import {
  composerOverrideScopeKey,
  updateComposerOverrideState,
  useComposerOverrideState,
} from "./composerOverridesStore";
import {
  SilanComposerTextarea,
  SilanComposerToolbar,
  SilanComposerTopTray,
} from "./SilanComposerChrome";
import { useSilanComposerQueue } from "./useSilanComposerQueue";
import { useSilanComposerSecretGuard } from "./useSilanComposerSecretGuard";
import { useSilanComposerSubmit } from "./useSilanComposerSubmit";

export function SilanComposer({
  environmentId,
  explicitEnvironmentId,
  conversationId,
  draftSpaceId,
  draftMountId,
  conversation,
  messageCount = 0,
  onOptimisticMessageChange,
  modelConfigured,
  noteReference,
  notes,
  memories,
  onOpenNotes,
  onNewTopic,
  onDraftBot,
  canSave,
  onCreated,
  onConflict,
  onDenied,
  pinEnvironment,
  placeholderOverride,
  trailingStartSlot,
  maxWidthClass = "max-w-(--silan-stage-max-w)",
  openPopover: controlledOpenPopover,
  onOpenPopoverChange,
  onRequestEditLastMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId | null;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly draftMountId?: SilanSpaceMountId | null | undefined;
  readonly conversation: Conversation | null;
  readonly messageCount?: number | undefined;
  readonly onOptimisticMessageChange?:
    | ((message: SilanOptimisticUserMessage | null) => void)
    | undefined;
  readonly modelConfigured: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId) => void;
  readonly onNewTopic: () => void;
  readonly onDraftBot?: (() => void) | undefined;
  readonly canSave: boolean;
  readonly onCreated: (id: SilanConversationId) => Promise<void>;
  readonly onConflict: () => void;
  readonly onDenied: () => void;
  readonly pinEnvironment: () => Promise<void>;
  readonly placeholderOverride?: string | undefined;
  readonly trailingStartSlot?: import("react").ReactNode | undefined;
  readonly maxWidthClass?: string;
  readonly openPopover?: SilanComposerPopoverKind | undefined;
  readonly onOpenPopoverChange?: ((next: SilanComposerPopoverKind) => void) | undefined;
  readonly onRequestEditLastMessage?: (() => void) | undefined;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const draftAtom = silanDrafts.atom(environmentId, conversationId);
  const draft = useAtomValue(draftAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const savedModel = serverConfig?.settings.silanModel ?? null;
  const canUpdateSilanModel = useAtomValue(
    serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId),
  );
  const updateSilanModelSettings = useAtomCommand(serverEnvironment.updateSilanModelSettings, {
    reportFailure: false,
  });
  const savedFavorites = savedModel?.favoriteModels ?? [];
  const savedFavoritesKey = savedFavorites.join("\0");
  const [optimisticFavorites, setOptimisticFavorites] = useState<{
    readonly baseKey: string;
    readonly items: ReadonlyArray<string>;
  } | null>(null);
  const effectiveFavorites =
    optimisticFavorites && optimisticFavorites.baseKey === savedFavoritesKey
      ? optimisticFavorites.items
      : savedFavorites;
  const [recentState, setRecentState] = useState<{
    readonly envId: string;
    readonly items: ReadonlyArray<string>;
  }>(() => ({
    envId: String(environmentId),
    items: readRecentSilanModels(String(environmentId)),
  }));
  const recentModelIds =
    recentState.envId === String(environmentId)
      ? recentState.items
      : readRecentSilanModels(String(environmentId));
  const handleToggleFavoriteModel = (modelId: string) => {
    if (!savedModel || !canUpdateSilanModel) return;
    const nextFavorites = toggleFavoriteSilanModel(effectiveFavorites, modelId);
    const payload = buildSilanModelSettingsWriteWithFavorites(savedModel, nextFavorites);
    if (!payload) return;
    setOptimisticFavorites({ baseKey: savedFavoritesKey, items: nextFavorites });
    void updateSilanModelSettings({ environmentId, input: { model: payload } });
  };
  const modelChoices = buildSilanComposerModelChoices(savedModel);
  const overrideScopeKey = composerOverrideScopeKey(environmentId, conversationId);
  const activeOverrideState = useComposerOverrideState(overrideScopeKey);
  const updateOverrideState = (
    updater: (prev: SilanComposerOverrideState) => SilanComposerOverrideState,
  ) => {
    updateComposerOverrideState(overrideScopeKey, updater);
  };
  const resolvedSelection = resolveEffectiveComposerSelection({
    state: activeOverrideState,
    savedModel,
    choices: modelChoices,
  });
  const fallbackVisionModel = findFallbackVisionModel(
    modelChoices,
    resolvedSelection.activeModelId,
  );
  const [uncontrolledOpenPopover, setUncontrolledOpenPopover] =
    useState<SilanComposerPopoverKind>(null);
  const openPopover =
    controlledOpenPopover !== undefined ? controlledOpenPopover : uncontrolledOpenPopover;
  const setOpenPopover = useStableCallback(
    (
      next:
        | SilanComposerPopoverKind
        | ((prev: SilanComposerPopoverKind) => SilanComposerPopoverKind),
    ) => {
      const resolved = typeof next === "function" ? next(openPopover) : next;
      if (controlledOpenPopover === undefined) {
        setUncontrolledOpenPopover(resolved);
      }
      onOpenPopoverChange?.(resolved);
    },
  );
  const [dragActive, setDragActive] = useState(false);
  const canCreate = useAtomValue(silan.createConversation.permissionAtom(environmentId));
  const canAppend = useAtomValue(silan.appendUserMessage.permissionAtom(environmentId));
  const canStop = useAtomValue(silan.stopRun.permissionAtom(environmentId));
  const effectiveSpaceId = conversation?.spaceId ?? draftSpaceId ?? null;
  const activeRun = useAtomValue(
    conversationId ? silan.activeRun(environmentId)(conversationId) : noRun,
  );
  const latestRun = useAtomValue(
    conversationId ? silan.latestRun(environmentId)(conversationId) : noRun,
  );
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const bots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];
  const canRetry = latestRun ? isSilanRunRetryable(latestRun) : false;
  const stopRun = useAtomCommand(silan.stopRun);
  const [stopping, setStopping] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isComposingRef = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isSaving = useRef(false);
  const markSaving = (value: boolean) => {
    isSaving.current = value;
    setSaving(value);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds global Cmd/Ctrl+Shift+M/E shortcuts while composer is mounted
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return;
      if (event.code === "KeyM" && modelChoices.length > 0) {
        event.preventDefault();
        setOpenPopover((prev) => (prev === "model" ? null : "model"));
      } else if (event.code === "KeyE" && resolvedSelection.supportedEfforts.length > 0) {
        event.preventDefault();
        setOpenPopover((prev) => (prev === "effort" ? null : "effort"));
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [modelChoices.length, resolvedSelection.supportedEfforts.length, setOpenPopover]);
  const pendingMessage =
    draft.pending?._tag === "Create"
      ? draft.pending.input.initialMessage
      : draft.pending && "content" in draft.pending.input
        ? draft.pending.input
        : undefined;
  const attachedNote = draft.pending ? pendingMessage?.noteReference : noteReference;
  const attachedNoteTitle = attachedNote
    ? notes.find((page) => page.id === attachedNote.objectId)?.title?.trim() || null
    : null;
  const pendingMaterialNames = pendingMessage?.runRequest?.materials.map(({ name }) => name);
  const canSubmit = canSave && (conversationId === null ? canCreate : canAppend);
  const replying = Boolean(activeRun);
  const {
    allAttachments,
    readyChatAttachments,
    hasBlockingAttachments,
    readyImageCount,
    handleAttachFiles,
    removeAttachment,
    removeReadyImages,
    retryAttachment,
    clearLocalAttachments,
  } = useComposerAttachments({
    environmentId,
    conversationId,
    materials: draft.materials,
    persistedAttachments: draft.attachments,
    pinEnvironment,
    setError,
  });
  const {
    queueScopeKey,
    queueState,
    serverQueueEnabled,
    handleSendQueuedNow,
    handleSaveQueuedEdit,
    handleQueueMutationFailure,
    handleWithdrawQueued,
    handleReorderQueued,
    handleMergeQueued,
    handleUndoMergeQueued,
  } = useSilanComposerQueue({
    environmentId,
    conversationId,
    conversation,
    activeRun,
    latestRun,
    canStop,
    messageCount,
    modelConfigured,
    onOptimisticMessageChange,
    onRestoreWithdrawnItem: (item) => {
      const current = registry.get(draftAtom);
      const merged = mergeWithdrawnQueueItemIntoDraft({
        draftText: current.text,
        draftAttachments: readyChatAttachments,
        draftMaterials: current.materials ?? [],
        draftNoteReference: noteReference,
        item,
      });
      silanDrafts.setText(registry, environmentId, conversationId, merged.nextText);
      if (merged.nextAttachments.length > 0) {
        silanDrafts.editAttachments(registry, environmentId, conversationId, () => [
          ...merged.nextAttachments,
        ]);
      }
      if (merged.nextMaterials.length > 0) {
        silanDrafts.editMaterials(registry, environmentId, conversationId, () => [
          ...merged.nextMaterials,
        ]);
      }
      if (merged.nextNoteReference && merged.nextNoteReference !== noteReference) {
        useRightPanelStore.getState().updateSilanNotesPanel(environmentId, {
          pageId: merged.nextNoteReference.objectId,
          reference: merged.nextNoteReference,
        });
      }
      textareaRef.current?.focus();
    },
    onDenied,
    onConflict,
    setError,
    setStopping,
    isSaving,
    markSaving,
  });
  const {
    activeTrigger,
    triggerKey,
    menuOptions,
    mentionGroups,
    clampedOptionIndex,
    visibleMentions,
    mentionedBotIds,
    applyMenuOption,
    syncMentionsWithText,
    removeMention,
    clearAttachedNote,
    clearMentions,
    setActiveOptionIndex,
    setCaretOffset,
    setDismissedTriggerKey,
  } = useComposerMentions({
    environmentId,
    conversationId,
    explicitEnvironmentId,
    draft,
    noteReference,
    openPopover,
    notes,
    bots,
    memories,
    conversation,
    draftSpaceId,
    textareaRef,
    onNewTopic,
    onDraftBot,
    onOpenNotes,
  });
  const {
    canStoreSecret,
    effectiveSpaceTitle,
    secretInterception,
    secretSaving,
    secretError,
    interceptBeforeSend,
    resetInterception,
    handleDraftTextChanged,
    handleSaveSecretAndReplace,
    handleStripSecretAndSend,
    handleSendSecretAnyway,
    dismissInterception,
  } = useSilanComposerSecretGuard({
    environmentId,
    conversationId,
    effectiveSpaceId,
    isComposingRef,
    isSavingRef: isSaving,
    readyChatAttachmentCount: readyChatAttachments.length,
    syncMentionsWithText,
    onBypassSave: () => void save(undefined, { bypassSecretCheck: true }),
    onDenied,
  });

  const { save } = useSilanComposerSubmit({
    environmentId,
    conversationId,
    draftSpaceId,
    draftMountId,
    conversation,
    messageCount,
    modelConfigured,
    savedModel,
    resolvedSelection,
    overrideScopeKey,
    updateOverrideState,
    noteReference,
    readyChatAttachments,
    mentionedBotIds,
    canSubmit,
    canStop,
    replying,
    activeRun,
    hasBlockingAttachments,
    isComposingRef,
    isSaving,
    markSaving,
    setStopping,
    setError,
    queueScopeKey,
    queueItemCount: queueState.items.length,
    serverQueueEnabled,
    handleQueueMutationFailure,
    interceptBeforeSend,
    resetInterception,
    clearMentions,
    clearLocalAttachments,
    onOptimisticMessageChange,
    onCreated,
    onConflict,
    onDenied,
  });

  async function stop() {
    if (!conversationId || !activeRun || !canStop || stopping) return;
    setStopping(true);
    const result = await stopRun({
      environmentId,
      input: { conversationId, runId: activeRun.id, commandId: CommandId.make(randomUUID()) },
    });
    setStopping(false);
    if (result._tag === "Failure" && isSilanAccessDenied(squashAtomCommandFailure(result))) {
      onDenied();
    }
  }

  function discardPending() {
    if (isSaving.current) return;
    silanDrafts.discardPending(registry, environmentId, conversationId);
    setError(null);
    textareaRef.current?.focus();
  }

  const showNonVisionGuard =
    readyImageCount > 0 && isKnownNonVisionSilanModel(resolvedSelection.activeModelId);

  const { showPendingBanner } = resolveSilanPendingDisplay({
    hasPending: draft.pending !== null,
    saving,
  });
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const composerAction = silanComposerAction({
    replying,
    pending: showPendingBanner,
    text: draft.text,
    hasAttachments: !saving && readyChatAttachments.length > 0,
  });
  const sendDisabled =
    saving ||
    !canSubmit ||
    hasBlockingAttachments ||
    (!showPendingBanner && !draft.text.trim() && readyChatAttachments.length === 0);
  const submitLabel = saving
    ? modelConfigured
      ? gt("Sending…")
      : gt("Saving…")
    : hasBlockingAttachments
      ? gt("Wait for upload or remove failed files to send")
      : showPendingBanner
        ? pendingMessage
          ? gt("Confirm previous message")
          : gt("Continue")
        : replying
          ? gt("Add to queue")
          : modelConfigured
            ? gt("Send", { $context: "silan composer send button" })
            : gt("Save message");

  const hasRetryOrContinue =
    !activeRun && latestRun && (latestRun.status === "interrupted" || canRetry) && modelConfigured;

  const expanded = isSilanComposerExpanded({
    text: draft.text,
    hasAttachments: !saving && allAttachments.length > 0,
    hasMentions: !saving && (Boolean(attachedNote) || visibleMentions.length > 0),
    hasPending: showPendingBanner,
    hasFooterNotice: Boolean(error) || Boolean(hasRetryOrContinue) || replying,
  });

  const modelEffortPills = modelConfigured ? (
    <SilanComposerModelEffortPills
      choices={modelChoices}
      activeModelId={resolvedSelection.activeModelId}
      activeModelLabel={resolvedSelection.activeModelLabel}
      supportedEfforts={resolvedSelection.supportedEfforts}
      thinking={resolvedSelection.thinking}
      activeEffort={resolvedSelection.activeEffort}
      favoriteModelIds={effectiveFavorites}
      recentModelIds={recentModelIds}
      canToggleFavorite={Boolean(savedModel && canUpdateSilanModel)}
      openPopover={openPopover}
      onOpenPopoverChange={(next) => {
        if (next !== null) setDismissedTriggerKey(triggerKey);
        setOpenPopover(next);
      }}
      onSelectModel={(modelId, scope) => {
        const nextRecent = recordRecentSilanModel(String(environmentId), modelId);
        setRecentState({ envId: String(environmentId), items: nextRecent });
        updateOverrideState((prev) => applyComposerModelSelection(prev, modelId, scope));
      }}
      onSelectEffort={(effort, scope) =>
        updateOverrideState((prev) => applyComposerEffortSelection(prev, effort, scope))
      }
      onToggleFavorite={handleToggleFavoriteModel}
    />
  ) : null;

  const textareaNode = (
    <SilanComposerTextarea
      textareaRef={textareaRef}
      replying={replying}
      placeholderOverride={placeholderOverride}
      value={draft.text}
      modelConfigured={modelConfigured}
      hasActiveMenu={Boolean(activeTrigger)}
      menuOptions={menuOptions}
      clampedOptionIndex={clampedOptionIndex}
      sendShortcut={sendShortcut}
      isComposing={() => isComposingRef.current}
      onCompositionStart={() => {
        isComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false;
      }}
      onChangeValue={(nextValue, selectionStart) => {
        setCaretOffset(selectionStart);
        setActiveOptionIndex(0);
        setDismissedTriggerKey(null);
        if (openPopover !== null) setOpenPopover(null);
        handleDraftTextChanged(nextValue);
        silanDrafts.setText(registry, environmentId, conversationId, nextValue);
        syncMentionsWithText(nextValue);
        if (draft.text === "" && nextValue !== "") void pinEnvironment();
      }}
      onCaretChange={setCaretOffset}
      onAttachFiles={handleAttachFiles}
      onNavigateMenu={(direction) =>
        setActiveOptionIndex((prev) =>
          direction === "next"
            ? (prev + 1) % menuOptions.length
            : prev <= 0
              ? menuOptions.length - 1
              : prev - 1,
        )
      }
      onApplyMenuOption={applyMenuOption}
      onDismissMenu={() => setDismissedTriggerKey(triggerKey)}
      onRequestSubmit={() => form.current?.requestSubmit()}
      onRequestInterruptSend={() => void save(undefined, { mode: "interrupt" })}
      onRequestEditLastMessage={onRequestEditLastMessage}
    />
  );

  return (
    <div data-silan-composer-root="" className={cn("relative mx-auto w-full", maxWidthClass)}>
      {modelConfigured ? (
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          accept="image/*,.pdf,.doc,.docx,.txt,.md,.csv,.tsv,.json,.log,text/plain,text/markdown,text/csv"
          onChange={(event) => {
            const files = event.currentTarget.files;
            if (files && files.length > 0) {
              handleAttachFiles(files);
            }
            event.currentTarget.value = "";
          }}
        />
      ) : null}

      {/* `@` Mention & `/` Quick-Action Popover with 140ms GlideMenu highlight (parts-spec sections 5 & 10) */}
      <ComposerMentionPopover
        open={Boolean(activeTrigger && menuOptions.length > 0)}
        activeTrigger={activeTrigger}
        menuOptions={menuOptions}
        mentionGroups={mentionGroups}
        clampedOptionIndex={clampedOptionIndex}
        onHighlight={setActiveOptionIndex}
        onChoose={applyMenuOption}
      />

      {queueScopeKey && queueState.items.length > 0 ? (
        <SilanQueueCloud
          mode="conversation"
          items={queueState.items}
          expanded={queueState.expanded}
          selectedId={queueState.selectedId}
          editingId={queueState.editingId}
          editDraft={queueState.editDraft}
          replying={replying}
          canUndoMerge={queueState.mergedUndoSnapshot !== null}
          onToggleExpanded={(next) =>
            useSilanQueueStore.getState().toggleExpanded(queueScopeKey, next)
          }
          onSelectItem={(id) => useSilanQueueStore.getState().selectItem(queueScopeKey, id)}
          onSendNow={(id) => void handleSendQueuedNow(id)}
          onBeginEdit={(id) => useSilanQueueStore.getState().beginEdit(queueScopeKey, id)}
          onChangeEditDraft={(nextDraft) =>
            useSilanQueueStore.getState().updateEditDraft(queueScopeKey, nextDraft)
          }
          onCancelEdit={() => useSilanQueueStore.getState().cancelEdit(queueScopeKey)}
          onSaveEdit={() => void handleSaveQueuedEdit()}
          onWithdraw={(id) => void handleWithdrawQueued(id)}
          onReorder={(id, direction) => void handleReorderQueued(id, direction)}
          onMergeAll={() => void handleMergeQueued()}
          onUndoMerge={() => void handleUndoMergeQueued()}
        />
      ) : null}

      {secretInterception && secretInterception.length > 0 ? (
        <SilanComposerSecretBar
          matches={secretInterception}
          spaceTitle={effectiveSpaceId !== null ? (effectiveSpaceTitle ?? gt("This space")) : null}
          canSaveToVault={canStoreSecret}
          saving={secretSaving}
          error={secretError}
          onSaveAndReplace={(options) => void handleSaveSecretAndReplace(options)}
          onStripAndSend={handleStripSecretAndSend}
          onSendAnyway={handleSendSecretAnyway}
          onDismiss={dismissInterception}
        />
      ) : null}

      <form
        ref={form}
        data-silan-composer=""
        data-pill-layout={expanded ? "expanded" : "idle"}
        data-popover-open={openPopover !== null ? "true" : undefined}
        data-steering={replying ? "" : undefined}
        data-drag-active={dragActive ? "true" : undefined}
        onDragOver={(event) => {
          if (!modelConfigured) return;
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragActive(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragActive(false);
          }
        }}
        onDrop={(event) => {
          if (!modelConfigured) return;
          setDragActive(false);
          if (event.dataTransfer.files.length > 0) {
            event.preventDefault();
            handleAttachFiles(event.dataTransfer.files);
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <SilanComposerTopTray
          showPendingBanner={showPendingBanner}
          pendingContent={pendingMessage?.content}
          pendingMaterialNames={pendingMaterialNames}
          hasDraftPending={Boolean(draft.pending)}
          saving={saving}
          attachedNote={attachedNote}
          attachedNoteTitle={attachedNoteTitle}
          visibleMentions={visibleMentions}
          allAttachments={allAttachments}
          showNonVisionGuard={showNonVisionGuard}
          activeModelLabel={resolvedSelection.activeModelLabel}
          readyImageCount={readyImageCount}
          fallbackVisionModel={fallbackVisionModel}
          onDiscardPending={discardPending}
          onClearAttachedNote={clearAttachedNote}
          onRemoveMention={removeMention}
          onRemoveAttachment={removeAttachment}
          onRetryAttachment={retryAttachment}
          onSwitchVisionModel={(modelId) =>
            updateOverrideState((prev) => applyNonVisionFallbackModelSelection(prev, modelId))
          }
          onRemoveImages={removeReadyImages}
        />

        <div data-silan-composer-input-wrap="">{textareaNode}</div>

        <SilanComposerToolbar
          modelConfigured={modelConfigured}
          hasBlockingAttachments={hasBlockingAttachments}
          error={error}
          replying={replying}
          hasRetryOrContinue={Boolean(hasRetryOrContinue)}
          latestRunId={latestRun?.id ?? null}
          canRetry={canRetry}
          canSubmit={canSubmit}
          saving={saving}
          hasDraftPending={draft.pending !== null}
          trailingStartSlot={trailingStartSlot}
          modelEffortPills={modelEffortPills}
          expanded={expanded}
          composerAction={composerAction}
          canStop={canStop}
          stopping={stopping}
          sendDisabled={sendDisabled}
          submitLabel={submitLabel}
          modelSetupSearch={silanSettingsSearch(explicitEnvironmentId)}
          canInterruptSend={Boolean(
            replying &&
            !showPendingBanner &&
            conversation !== null &&
            (serverQueueEnabled || canStop),
          )}
          onPickFiles={() => fileInput.current?.click()}
          onRetryOrContinue={(runId) => void save(runId)}
          onStop={() => void stop()}
          onInterruptSend={() => void save(undefined, { mode: "interrupt" })}
        />
      </form>
    </div>
  );
}
