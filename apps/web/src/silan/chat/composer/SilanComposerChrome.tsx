import type { SilanObjectRef, SilanRunId } from "@t3tools/contracts/silan/domain";
import { hasSilanErrorTag } from "@t3tools/client-runtime/state/silan";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, NotebookPenIcon, PlusIcon, SquareIcon, XIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { Button, InlineButton } from "../../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { isMacPlatform } from "../../../lib/utils";
import { SILAN_COMPOSER_TEXTAREA_CLASS } from "../../../components/silan/SilanComposerBox";
import {
  SilanAttachmentTray,
  SilanNonVisionGuardBar,
} from "../../../components/silan/SilanComposerPillControls";
import {
  shouldSubmitSilanComposerKeyDown,
  type SilanComposerAttachmentItem,
  type SilanComposerModelChoice,
} from "../../../components/silan/silanComposerPill.logic";
import type { ComposerMenuOption, ComposerSelectedMention } from "../types";

export function resolveSilanComposerSaveError(
  failure: unknown,
  gt: ReturnType<typeof useGT>,
): {
  readonly shouldSettleFalse: boolean;
  readonly shouldNotifyConflict: boolean;
  readonly message: string;
} {
  if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) {
    return {
      shouldSettleFalse: true,
      shouldNotifyConflict: true,
      message: gt("The conversation changed. Try saving again."),
    };
  }
  if (
    hasSilanErrorTag(failure, "SilanRunRequestError") &&
    failure &&
    typeof failure === "object" &&
    "reason" in failure
  ) {
    switch (failure.reason) {
      case "busy":
        return {
          shouldSettleFalse: true,
          shouldNotifyConflict: false,
          message: gt("Wait for the current response before sending another message."),
        };
      case "oversizedInput":
        return {
          shouldSettleFalse: true,
          shouldNotifyConflict: false,
          message: gt("Shorten the message to send it to the model."),
        };
      case "unconfigured":
        return {
          shouldSettleFalse: true,
          shouldNotifyConflict: false,
          message: gt("The selected model is unavailable."),
        };
      case "invalidContinuation":
        return {
          shouldSettleFalse: true,
          shouldNotifyConflict: true,
          message: gt("The conversation changed. Try saving again."),
        };
      default:
        return {
          shouldSettleFalse: true,
          shouldNotifyConflict: false,
          message: gt("Choose a UTF-8 text file up to 32 KB."),
        };
    }
  }
  if (
    hasSilanErrorTag(failure, "SilanValidationError") &&
    failure &&
    typeof failure === "object" &&
    "reason" in failure &&
    (failure.reason === "invalidNoteReference" ||
      failure.reason === "invalidAttachments" ||
      failure.reason === "invalidMount")
  ) {
    return {
      shouldSettleFalse: true,
      shouldNotifyConflict: false,
      message:
        failure.reason === "invalidAttachments"
          ? gt("One or more attachments expired or could not be used. Remove and re-attach them.")
          : failure.reason === "invalidMount"
            ? gt("The selected mount is no longer available in this space.")
            : gt("The selected note or blocks are unavailable."),
    };
  }
  const shouldSettleFalse = [
    "SilanValidationError",
    "SilanCommandConflictError",
    "SilanConversationNotFoundError",
  ].some((tag) => hasSilanErrorTag(failure, tag));
  return {
    shouldSettleFalse,
    shouldNotifyConflict: false,
    message: gt("Could not save the message. Your text is still here."),
  };
}

export function SilanComposerTopTray({
  showPendingBanner,
  pendingContent,
  pendingMaterialNames,
  hasDraftPending,
  saving,
  attachedNote,
  attachedNoteTitle,
  visibleMentions,
  allAttachments,
  showNonVisionGuard,
  activeModelLabel,
  readyImageCount,
  fallbackVisionModel,
  onDiscardPending,
  onClearAttachedNote,
  onRemoveMention,
  onRemoveAttachment,
  onRetryAttachment,
  onSwitchVisionModel,
  onRemoveImages,
}: {
  readonly showPendingBanner: boolean;
  readonly pendingContent: string | undefined;
  readonly pendingMaterialNames: ReadonlyArray<string> | undefined;
  readonly hasDraftPending: boolean;
  readonly saving: boolean;
  readonly attachedNote: SilanObjectRef | null | undefined;
  readonly attachedNoteTitle: string | null;
  readonly visibleMentions: ReadonlyArray<ComposerSelectedMention>;
  readonly allAttachments: ReadonlyArray<SilanComposerAttachmentItem>;
  readonly showNonVisionGuard: boolean;
  readonly activeModelLabel: string;
  readonly readyImageCount: number;
  readonly fallbackVisionModel: SilanComposerModelChoice | null;
  readonly onDiscardPending: () => void;
  readonly onClearAttachedNote: (ref: SilanObjectRef) => void;
  readonly onRemoveMention: (mention: ComposerSelectedMention) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onRetryAttachment: (id: string) => void;
  readonly onSwitchVisionModel: (modelId: string) => void;
  readonly onRemoveImages: () => void;
}) {
  const gt = useGT();
  return (
    <div data-silan-pill-top="">
      {showPendingBanner ? (
        <div role="status" className="rounded-xl border border-border p-2.5 text-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              {pendingContent !== undefined ? (
                <>
                  <T>
                    A previous message is awaiting confirmation. Retry confirms that exact message;
                    your edits below are kept separately.
                  </T>
                  <p className="mt-1 whitespace-pre-wrap">{pendingContent}</p>
                </>
              ) : (
                <T>Continue</T>
              )}
            </div>
            <span className="shrink-0 text-xs">
              <InlineButton tone="muted" disabled={saving} onClick={onDiscardPending}>
                {gt("Discard")}
              </InlineButton>
            </span>
          </div>
          {pendingMaterialNames?.length ? (
            <p className="mt-1 text-xs text-muted-foreground">{pendingMaterialNames.join(", ")}</p>
          ) : null}
        </div>
      ) : null}

      {!saving && (attachedNote || visibleMentions.length > 0) ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {attachedNote ? (
            <span className="inline-flex h-5.5 items-center gap-1 rounded-md bg-silan-mist px-2 text-xs font-medium text-foreground">
              <NotebookPenIcon aria-hidden="true" className="size-3 text-muted-foreground" />
              <span className="max-w-44 truncate">
                {attachedNoteTitle ??
                  (attachedNote.blockIds ? gt("Shared blocks") : gt("Shared note"))}
              </span>
              {!hasDraftPending ? (
                <button
                  type="button"
                  aria-label={gt("Clear selection")}
                  className="inline-grid size-4 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-silan-row hover:text-foreground"
                  onClick={() => onClearAttachedNote(attachedNote)}
                >
                  <XIcon aria-hidden="true" className="size-2.5" />
                </button>
              ) : null}
            </span>
          ) : null}
          {visibleMentions
            .filter(
              (mention) =>
                mention.noteId === undefined || mention.noteId !== attachedNote?.objectId,
            )
            .map((mention) => (
              <span
                key={mention.key}
                className="inline-flex h-5.5 items-center gap-1 rounded-md bg-silan-mist px-2 text-xs font-medium text-foreground"
              >
                <span className="max-w-40 truncate">{mention.label}</span>
                <button
                  type="button"
                  aria-label={gt("Remove")}
                  className="inline-grid size-4 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-silan-row hover:text-foreground"
                  onClick={() => onRemoveMention(mention)}
                >
                  <XIcon aria-hidden="true" className="size-2.5" />
                </button>
              </span>
            ))}
        </div>
      ) : null}

      <SilanAttachmentTray
        items={saving ? [] : allAttachments}
        onRemove={onRemoveAttachment}
        onRetry={onRetryAttachment}
      />

      {showNonVisionGuard ? (
        <SilanNonVisionGuardBar
          modelLabel={activeModelLabel}
          imageCount={readyImageCount}
          fallbackVisionModel={fallbackVisionModel}
          onSwitchModel={onSwitchVisionModel}
          onRemoveImages={onRemoveImages}
        />
      ) : null}
    </div>
  );
}

export function SilanComposerToolbar({
  modelConfigured,
  hasBlockingAttachments,
  error,
  replying,
  hasRetryOrContinue,
  latestRunId,
  canRetry,
  canSubmit,
  saving,
  hasDraftPending,
  trailingStartSlot,
  modelEffortPills,
  expanded,
  composerAction,
  canStop,
  stopping,
  sendDisabled,
  submitLabel,
  canInterruptSend,
  modelSetupSearch,
  onPickFiles,
  onRetryOrContinue,
  onStop,
  onInterruptSend,
}: {
  readonly modelConfigured: boolean;
  readonly hasBlockingAttachments: boolean;
  readonly error: string | null;
  readonly replying: boolean;
  readonly hasRetryOrContinue: boolean;
  readonly latestRunId: SilanRunId | null;
  readonly canRetry: boolean;
  readonly canSubmit: boolean;
  readonly saving: boolean;
  readonly hasDraftPending: boolean;
  readonly trailingStartSlot?: ReactNode | undefined;
  readonly modelEffortPills: ReactNode;
  readonly expanded: boolean;
  readonly composerAction: "send" | "stop";
  readonly canStop: boolean;
  readonly stopping: boolean;
  readonly sendDisabled: boolean;
  readonly submitLabel: string;
  readonly canInterruptSend?: boolean | undefined;
  readonly modelSetupSearch?: { readonly machine?: string } | undefined;
  readonly onPickFiles: () => void;
  readonly onRetryOrContinue: (runId: SilanRunId) => void;
  readonly onStop: () => void;
  readonly onInterruptSend?: (() => void) | undefined;
}) {
  const gt = useGT();
  const modEnterShortcut =
    typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵";
  return (
    <div data-silan-composer-toolbar="">
      <div data-silan-composer-toolbar-left="">
        {modelConfigured ? (
          <button
            type="button"
            data-silan-pill-ic=""
            aria-label={gt("Attach image or document")}
            onClick={onPickFiles}
          >
            <PlusIcon aria-hidden="true" className="size-4" strokeWidth={1.75} />
          </button>
        ) : null}
        {modelEffortPills}
        {hasBlockingAttachments ? (
          <span className="truncate text-xs text-muted-foreground" role="status">
            {gt("Wait for upload or remove failed files to send")}
          </span>
        ) : error ? (
          <p className="text-xs text-destructive" role="status">
            {error}
          </p>
        ) : replying ? (
          <span className="truncate text-xs text-muted-foreground">
            {gt("Replying · ↵ queues, {shortcut} interrupts", {
              shortcut: modEnterShortcut,
              $context: "silan composer streaming status",
            })}
          </span>
        ) : !modelConfigured ? (
          <span
            data-testid="silan-composer-unconfigured-hint"
            className="inline-flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
            role="status"
          >
            <span className="truncate">
              {gt("No model set up yet. Messages are saved here, not sent.", {
                $context: "silan composer unconfigured hint",
              })}
            </span>
            <InlineButton
              tone="default"
              render={
                <Link
                  to="/settings/silan-model"
                  search={modelSetupSearch ?? {}}
                  hash="silan-model"
                />
              }
            >
              {gt("Set up a model", { $context: "silan composer unconfigured hint action" })}
            </InlineButton>
          </span>
        ) : null}
      </div>

      <div data-silan-pill-trailing="">
        {hasRetryOrContinue && latestRunId ? (
          <Button
            size="sm"
            variant="ghost"
            type="button"
            disabled={!canSubmit || saving || hasDraftPending}
            onClick={() => onRetryOrContinue(latestRunId)}
          >
            {canRetry ? <T>Retry response</T> : <T>Continue</T>}
          </Button>
        ) : null}
        {trailingStartSlot}
        {replying && composerAction === "send" && canInterruptSend && onInterruptSend ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="silan-composer-interrupt-send"
            disabled={sendDisabled || stopping}
            onClick={onInterruptSend}
          >
            <span>
              {gt("Interrupt & send", { $context: "silan composer interrupt send button" })}
            </span>
            <kbd
              aria-hidden="true"
              data-silan-mono=""
              className="ms-1 text-2xs text-muted-foreground"
            >
              {modEnterShortcut}
            </kbd>
          </Button>
        ) : expanded && replying && composerAction === "send" ? (
          <span className="me-1 text-xs">
            <InlineButton tone="muted" disabled={!canStop || stopping} onClick={onStop}>
              {gt("Stop")}
            </InlineButton>
          </span>
        ) : null}
        {composerAction === "stop" ? (
          <button
            type="button"
            data-silan-pill-send=""
            data-state="stop"
            aria-label={gt("Stop")}
            disabled={!canStop || stopping}
            onClick={onStop}
          >
            <SquareIcon aria-hidden="true" className="size-3 fill-current" />
          </button>
        ) : replying ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="submit"
                  data-silan-pill-send=""
                  data-state={sendDisabled ? "disabled" : "ready"}
                  data-testid="silan-composer-queue-send"
                  aria-label={submitLabel}
                  aria-busy={saving}
                  disabled={sendDisabled}
                />
              }
            >
              <ArrowUpIcon aria-hidden="true" className="size-4" strokeWidth={2} />
            </TooltipTrigger>
            <TooltipPopup side="top">
              {gt("Queue (sends after reply) · ↵", {
                $context: "silan composer queue button tooltip",
              })}
            </TooltipPopup>
          </Tooltip>
        ) : (
          <button
            type="submit"
            data-silan-pill-send=""
            data-state={sendDisabled ? "disabled" : "ready"}
            aria-label={submitLabel}
            aria-busy={saving}
            disabled={sendDisabled}
          >
            <ArrowUpIcon aria-hidden="true" className="size-4" strokeWidth={2} />
          </button>
        )}
      </div>
    </div>
  );
}

export function SilanComposerTextarea({
  textareaRef,
  replying,
  placeholderOverride,
  value,
  modelConfigured,
  hasActiveMenu,
  menuOptions,
  clampedOptionIndex,
  sendShortcut,
  isComposing,
  onCompositionStart,
  onCompositionEnd,
  onChangeValue,
  onCaretChange,
  onAttachFiles,
  onNavigateMenu,
  onApplyMenuOption,
  onDismissMenu,
  onRequestSubmit,
  onRequestInterruptSend,
  onRequestEditLastMessage,
}: {
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly replying: boolean;
  readonly placeholderOverride?: string | undefined;
  readonly value: string;
  readonly modelConfigured: boolean;
  readonly hasActiveMenu: boolean;
  readonly menuOptions: ReadonlyArray<ComposerMenuOption>;
  readonly clampedOptionIndex: number;
  readonly sendShortcut: Parameters<typeof shouldSubmitSilanComposerKeyDown>[0]["sendShortcut"];
  readonly isComposing: () => boolean;
  readonly onCompositionStart: () => void;
  readonly onCompositionEnd: () => void;
  readonly onChangeValue: (nextValue: string, selectionStart: number) => void;
  readonly onCaretChange: (offset: number) => void;
  readonly onAttachFiles: (files: ReadonlyArray<File>) => void;
  readonly onNavigateMenu: (direction: "next" | "prev") => void;
  readonly onApplyMenuOption: (option: ComposerMenuOption) => void;
  readonly onDismissMenu: () => void;
  readonly onRequestSubmit: () => void;
  readonly onRequestInterruptSend?: (() => void) | undefined;
  readonly onRequestEditLastMessage?: (() => void) | undefined;
}) {
  const gt = useGT();
  const defaultPlaceholder = gt("Write a message…", { $context: "silan composer placeholder" });
  const modEnterShortcut =
    typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵";
  const streamingPlaceholder = gt(
    "Enter to queue after reply, or {shortcut} to interrupt and send now",
    {
      shortcut: modEnterShortcut,
      $context: "silan composer streaming placeholder",
    },
  );
  return (
    <textarea
      ref={textareaRef}
      data-silan-composer-input=""
      aria-label={
        replying ? streamingPlaceholder : (placeholderOverride ?? gt("Message for Silan"))
      }
      placeholder={replying ? streamingPlaceholder : (placeholderOverride ?? defaultPlaceholder)}
      value={value}
      maxLength={32000}
      rows={1}
      spellCheck={false}
      className={SILAN_COMPOSER_TEXTAREA_CLASS}
      onCompositionStart={onCompositionStart}
      onCompositionEnd={onCompositionEnd}
      onChange={(event) => {
        const nextValue = event.target.value;
        onChangeValue(nextValue, event.target.selectionStart ?? nextValue.length);
      }}
      onSelect={(event) => {
        onCaretChange(event.currentTarget.selectionStart ?? 0);
      }}
      onPaste={(event) => {
        if (!modelConfigured) return;
        const pastedFiles: File[] = [];
        for (const item of Array.from(event.clipboardData?.items ?? [])) {
          if (item.kind === "file") {
            const file = item.getAsFile();
            if (file) pastedFiles.push(file);
          }
        }
        if (pastedFiles.length > 0) {
          event.preventDefault();
          onAttachFiles(pastedFiles);
        }
      }}
      onKeyDown={(event) => {
        if (
          hasActiveMenu &&
          menuOptions.length > 0 &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229
        ) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            onNavigateMenu("next");
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            onNavigateMenu("prev");
            return;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            const selected = menuOptions[clampedOptionIndex];
            if (selected) onApplyMenuOption(selected);
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            onDismissMenu();
            return;
          }
        }
        if (
          !hasActiveMenu &&
          !replying &&
          value.length === 0 &&
          event.key === "ArrowUp" &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !isComposing() &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229 &&
          onRequestEditLastMessage
        ) {
          event.preventDefault();
          onRequestEditLastMessage();
          return;
        }
        if (
          replying &&
          value.trim().length > 0 &&
          event.key === "Enter" &&
          (event.metaKey || event.ctrlKey) &&
          !event.shiftKey &&
          !event.altKey &&
          !isComposing() &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229 &&
          onRequestInterruptSend
        ) {
          event.preventDefault();
          onRequestInterruptSend();
          return;
        }
        if (
          shouldSubmitSilanComposerKeyDown({
            key: event.key,
            shiftKey: event.shiftKey,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            isComposing: isComposing() || event.nativeEvent.isComposing,
            keyCode: event.keyCode,
            sendShortcut,
            text: value,
            platform: typeof navigator === "undefined" ? "" : navigator.platform,
          })
        ) {
          event.preventDefault();
          onRequestSubmit();
        }
      }}
    />
  );
}
