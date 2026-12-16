import { RegistryContext } from "@effect/atom-react";
import {
  makeSilanPendingMessage,
  resolveSilanClientTimeZone,
} from "@t3tools/client-runtime/operations/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isSilanAccessDenied } from "@t3tools/client-runtime/state/silan";
import {
  CommandId,
  type ChatAttachment,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import type {
  SilanBotId,
  SilanConversation as Conversation,
  SilanConversationId,
  SilanObjectRef,
  SilanRunId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import { SilanCommandId, type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useContext, type RefObject } from "react";

import {
  buildSilanRunRequestOverrides,
  resetOnceComposerOverrides,
  type resolveEffectiveComposerSelection,
  type SilanComposerOverrideState,
} from "../../../components/silan/silanComposerPill.logic";
import {
  SILAN_QUEUE_MAX_ITEMS,
  formatSilanQueueErrorMessage,
} from "../../../components/silan/silanQueueCloud.logic";
import { useSilanQueueStore } from "../../../components/silan/silanQueueStore";
import { isElectron } from "../../../env";
import { randomUUID } from "../../../lib/utils";
import { silan, silanDrafts } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { SilanOptimisticUserMessage } from "../types";
import {
  composerOverrideScopeKey,
  deleteComposerOverrideState,
  readComposerOverrideState,
  updateComposerOverrideState,
  writeComposerOverrideState,
} from "./composerOverridesStore";
import { resolveSilanComposerSaveError } from "./SilanComposerChrome";

export function useSilanComposerSubmit({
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
  queueItemCount,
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
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly draftMountId?: SilanSpaceMountId | null | undefined;
  readonly conversation: Conversation | null;
  readonly messageCount: number;
  readonly modelConfigured: boolean;
  readonly savedModel: ServerConfig["settings"]["silanModel"] | null;
  readonly resolvedSelection: ReturnType<typeof resolveEffectiveComposerSelection>;
  readonly overrideScopeKey: string;
  readonly updateOverrideState: (
    updater: (prev: SilanComposerOverrideState) => SilanComposerOverrideState,
  ) => void;
  readonly noteReference: SilanObjectRef | null;
  readonly readyChatAttachments: ReadonlyArray<ChatAttachment>;
  readonly mentionedBotIds: ReadonlyArray<SilanBotId>;
  readonly canSubmit: boolean;
  readonly canStop: boolean;
  readonly replying: boolean;
  readonly activeRun: SilanRunSummary | null | undefined;
  readonly hasBlockingAttachments: boolean;
  readonly isComposingRef: RefObject<boolean>;
  readonly isSaving: RefObject<boolean>;
  readonly markSaving: (value: boolean) => void;
  readonly setStopping: (value: boolean) => void;
  readonly setError: (message: string | null) => void;
  readonly queueScopeKey: string | null;
  readonly queueItemCount: number;
  readonly serverQueueEnabled: boolean;
  readonly handleQueueMutationFailure: (failure: unknown, fallbackMessage: string) => void;
  readonly interceptBeforeSend: (text: string) => boolean;
  readonly resetInterception: () => void;
  readonly clearMentions: () => void;
  readonly clearLocalAttachments: (options?: { readonly clearPersisted?: boolean }) => void;
  readonly onOptimisticMessageChange?:
    | ((message: SilanOptimisticUserMessage | null) => void)
    | undefined;
  readonly onCreated: (id: SilanConversationId) => Promise<void>;
  readonly onConflict: () => void;
  readonly onDenied: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const draftAtom = silanDrafts.atom(environmentId, conversationId);
  const createConversation = useAtomCommand(silan.createConversation, { reportFailure: false });
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, { reportFailure: false });
  const mutateQueue = useAtomCommand(silan.mutateQueue, { reportFailure: false });
  const stopRun = useAtomCommand(silan.stopRun);

  async function submitViaQueue(mode: "queue" | "interrupt") {
    const current = registry.get(draftAtom);
    if (!conversation || !queueScopeKey || !conversationId) return false;
    const trimmed = current.text.trim();
    if (trimmed.length === 0 && readyChatAttachments.length === 0) return false;
    if (mode === "queue" && queueItemCount >= SILAN_QUEUE_MAX_ITEMS) {
      setError(formatSilanQueueErrorMessage("queueFull", gt));
      return true;
    }
    const overrides = buildSilanRunRequestOverrides({
      selection: resolvedSelection,
      savedModel,
    });
    if (serverQueueEnabled) {
      const timeZone = resolveSilanClientTimeZone();
      markSaving(true);
      setError(null);
      const result = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId,
          change: {
            action: "enqueue",
            content: trimmed,
            ...(readyChatAttachments.length > 0 ? { attachments: readyChatAttachments } : {}),
            clientMetadata: {
              surface: isElectron ? "desktop" : "web",
              ...(timeZone === undefined ? {} : { timeZone }),
            },
            ...(noteReference ? { noteReference } : {}),
            ...(mentionedBotIds.length > 0 ? { botMentions: mentionedBotIds } : {}),
            ...(modelConfigured
              ? {
                  runRequest: {
                    materials: current.materials ?? [],
                    ...(overrides.model !== undefined ? { model: overrides.model } : {}),
                    ...(overrides.reasoningEffort !== undefined
                      ? { reasoningEffort: overrides.reasoningEffort }
                      : {}),
                  },
                }
              : {}),
            mode,
          },
        },
      });
      markSaving(false);
      if (result._tag === "Failure") {
        handleQueueMutationFailure(
          squashAtomCommandFailure(result),
          gt("Could not update the queue. Try again."),
        );
        return true;
      }
      if (result.value.status === "dispatched") {
        useSilanQueueStore.getState().markLandedContent(queueScopeKey, trimmed);
      }
    } else if (mode === "interrupt") {
      if (activeRun && canStop) {
        setStopping(true);
        const stopResult = await stopRun({
          environmentId,
          input: { conversationId, runId: activeRun.id, commandId: CommandId.make(randomUUID()) },
        });
        setStopping(false);
        if (
          stopResult._tag === "Failure" &&
          isSilanAccessDenied(squashAtomCommandFailure(stopResult))
        ) {
          onDenied();
          return true;
        }
      }
      return false;
    } else {
      useSilanQueueStore.getState().enqueue(queueScopeKey, {
        id: randomUUID(),
        content: trimmed,
        ...(readyChatAttachments.length > 0 ? { attachments: readyChatAttachments } : {}),
        ...(current.materials && current.materials.length > 0
          ? { materials: current.materials }
          : {}),
        ...(noteReference ? { noteReference } : {}),
        ...(overrides.model !== undefined || overrides.reasoningEffort !== undefined
          ? { runOverrides: overrides }
          : {}),
      });
    }
    silanDrafts.setText(registry, environmentId, conversationId, "");
    if (current.materials && current.materials.length > 0) {
      silanDrafts.editMaterials(registry, environmentId, conversationId, () => []);
    }
    clearMentions();
    updateOverrideState((prev) => resetOnceComposerOverrides(prev));
    clearLocalAttachments({ clearPersisted: true });
    setError(null);
    return true;
  }

  async function save(
    continueFromRunId?: SilanRunId,
    options?: {
      readonly bypassSecretCheck?: boolean;
      readonly mode?: "default" | "interrupt";
    },
  ) {
    if (!canSubmit || isSaving.current || hasBlockingAttachments || isComposingRef.current) return;
    const current = registry.get(draftAtom);
    if (!continueFromRunId && current.pending === null && !options?.bypassSecretCheck) {
      if (interceptBeforeSend(current.text)) return;
    }
    resetInterception();

    const wantInterrupt = options?.mode === "interrupt" && replying;
    if (
      (wantInterrupt || replying || queueItemCount > 0) &&
      !continueFromRunId &&
      conversation &&
      queueScopeKey &&
      current.pending === null
    ) {
      const handled = await submitViaQueue(wantInterrupt ? "interrupt" : "queue");
      if (handled) return;
    }

    const rawPending =
      current.pending ??
      (continueFromRunId && conversation
        ? {
            _tag: "Append" as const,
            input: {
              commandId: CommandId.make(randomUUID()),
              conversationId: conversation.id,
              expectedRevision: conversation.revision,
              continueFromRunId,
            },
          }
        : makeSilanPendingMessage({
            conversation,
            text: current.text,
            ...(readyChatAttachments.length > 0 ? { attachments: readyChatAttachments } : {}),
            surface: isElectron ? "desktop" : "web",
            commandId: randomUUID(),
            ...(conversation === null && draftSpaceId ? { spaceId: draftSpaceId } : {}),
            ...(conversation === null && draftSpaceId && draftMountId
              ? { mountId: draftMountId }
              : {}),
            ...(noteReference ? { noteReference } : {}),
            ...(modelConfigured
              ? {
                  runRequest: {
                    materials: current.materials ?? [],
                    ...buildSilanRunRequestOverrides({
                      selection: resolvedSelection,
                      savedModel,
                    }),
                  },
                }
              : {}),
          }));
    const pendingWithMentions =
      rawPending === null
        ? null
        : current.pending === null && mentionedBotIds.length > 0
          ? rawPending._tag === "Create" && rawPending.input.initialMessage
            ? {
                ...rawPending,
                input: {
                  ...rawPending.input,
                  initialMessage: {
                    ...rawPending.input.initialMessage,
                    botMentions: mentionedBotIds,
                  },
                },
              }
            : rawPending._tag === "Append" && "content" in rawPending.input
              ? {
                  ...rawPending,
                  input: {
                    ...rawPending.input,
                    botMentions: mentionedBotIds,
                  },
                }
              : rawPending
          : rawPending;
    const pending =
      pendingWithMentions === null
        ? null
        : current.pending === null && options?.bypassSecretCheck
          ? pendingWithMentions._tag === "Create"
            ? {
                ...pendingWithMentions,
                input: {
                  ...pendingWithMentions.input,
                  allowPlaintextSecretSend: true,
                },
              }
            : pendingWithMentions._tag === "Append" && "content" in pendingWithMentions.input
              ? {
                  ...pendingWithMentions,
                  input: {
                    ...pendingWithMentions.input,
                    allowPlaintextSecretSend: true,
                  },
                }
              : pendingWithMentions
          : pendingWithMentions;
    if (pending === null) return;
    const sendingFreshMessage = current.pending === null;
    const location = router.state.location;
    const sent =
      pending._tag === "Create"
        ? pending.input.initialMessage
        : "content" in pending.input
          ? pending.input
          : undefined;
    silanDrafts.update(registry, environmentId, conversationId, (draft) => ({
      ...draft,
      ...(sendingFreshMessage ? { text: "" } : {}),
      pending,
    }));
    if (sent && (sent.content.trim().length > 0 || (sent.attachments?.length ?? 0) > 0)) {
      onOptimisticMessageChange?.({
        commandId: pending.input.commandId,
        environmentId,
        conversationId,
        baseMessageCount: messageCount,
        content: sent.content,
        ...(sent.attachments?.length ? { attachments: sent.attachments } : {}),
      });
    }
    markSaving(true);
    setError(null);

    const settleDraft = (saved: boolean, createdConversationId?: SilanConversationId) => {
      silanDrafts.settlePending(registry, environmentId, conversationId, {
        commandId: pending.input.commandId,
        saved,
        sentContent: sent?.content,
        sentMaterials: sent?.runRequest?.materials,
        sentAttachments: sent?.attachments,
        ...(createdConversationId === undefined ? {} : { createdConversationId }),
        canMoveLocalFollowUp: router.state.location === location,
      });
    };

    const result = await (pending._tag === "Create"
      ? createConversation({ environmentId, input: pending.input })
      : appendUserMessage({ environmentId, input: pending.input }));
    markSaving(false);
    if (result._tag === "Success") {
      clearMentions();
      const nextOverrides = resetOnceComposerOverrides(readComposerOverrideState(overrideScopeKey));
      if (pending._tag === "Create") {
        const createdKey = composerOverrideScopeKey(environmentId, result.value.conversation.id);
        if (nextOverrides.topicModel !== null || nextOverrides.topicEffort !== "default") {
          writeComposerOverrideState(createdKey, nextOverrides);
        }
        deleteComposerOverrideState(overrideScopeKey);
      } else {
        updateComposerOverrideState(overrideScopeKey, resetOnceComposerOverrides);
      }
      clearLocalAttachments();
      settleDraft(true, pending._tag === "Create" ? result.value.conversation.id : undefined);
      if (pending._tag === "Create" && router.state.location === location) {
        await onCreated(result.value.conversation.id);
      }
      onOptimisticMessageChange?.(null);
      return;
    }
    onOptimisticMessageChange?.(null);
    const failure = squashAtomCommandFailure(result);
    if (isSilanAccessDenied(failure)) {
      onDenied();
      return;
    }
    const resolvedError = resolveSilanComposerSaveError(failure, gt);
    if (resolvedError.shouldSettleFalse) settleDraft(false);
    if (resolvedError.shouldNotifyConflict) onConflict();
    setError(resolvedError.message);
  }

  return { save };
}
