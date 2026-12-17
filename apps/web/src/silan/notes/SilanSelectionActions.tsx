import { useAtomValue } from "@effect/atom-react";
import type {
  DocumentSelectionToolbarActions,
  FormatState,
} from "@t3tools/notes/editor/DocumentEditor";
import { inlinePlainText, sliceInlineContent } from "@t3tools/notes/core/inline-content";
import type { NotePage } from "@t3tools/notes/core/types";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  SilanNoteBlockId,
  type SilanRevision,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanRewriteNoteSelectionInput } from "@t3tools/contracts/silan/notes";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { BoldIcon, CodeIcon, ItalicIcon, Link2Icon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button, InlineButton } from "../../components/ui/button";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  computeSelectionToolbarPosition,
  type SilanSelectionRewritePreset,
} from "./silanNotesEditing.logic";
import {
  canCommitSilanRewrite,
  clampSilanAiSource,
  stripSilanAiMetaChatter,
  type SilanRewriteStatus,
} from "./silanNotesAi.logic";

type SilanAiCommand = NonNullable<FormatState["ai"]>["command"];

// Unique for the page session: the editor writes each key at most once.
let rewriteSequence = 0;
const nextRewriteKey = () => `silan-rewrite-${(rewriteSequence += 1)}`;

function isImeComposing(event: {
  readonly nativeEvent: KeyboardEvent;
  readonly keyCode?: number;
}): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

function extractSelectedText(page: NotePage, state: FormatState): string {
  if (state.text !== undefined) return state.text;
  return state.ranges
    .map((range) => {
      const block = page.block_tree.by_id[range.blockId];
      if (!block) return "";
      return inlinePlainText(sliceInlineContent(block.content, range.start, range.end));
    })
    .filter(Boolean)
    .join("\n");
}

type RewriteErrorKind =
  | "unconfigured"
  | "readOnly"
  | "conflict"
  | "denied"
  | "failed"
  | "changed"
  | "undoChanged";

function silanRewriteErrorKind(error: unknown): RewriteErrorKind {
  const tagged =
    typeof error === "object" && error !== null && "_tag" in error
      ? (error as { _tag: string; reason?: string })
      : null;
  if (tagged?._tag === "SilanModelError") {
    return tagged.reason === "unconfigured" ? "unconfigured" : "failed";
  }
  switch (tagged?._tag) {
    case "SilanNoteError":
      return tagged.reason === "readOnly" ? "readOnly" : "failed";
    case "SilanRevisionConflictError":
    case "SilanCommandConflictError":
      return "conflict";
    case "SilanAccessDeniedError":
      return "denied";
    default:
      return "failed";
  }
}

interface RewriteMorph {
  readonly selectionKey: string;
  /** One per request: the editor writes a key's preview at most once. */
  readonly key: string;
  readonly preset: SilanSelectionRewritePreset;
  readonly instruction: string;
  readonly appliedInstruction: string;
  readonly status: SilanRewriteStatus;
  readonly preview: string;
  readonly errorKind: RewriteErrorKind | null;
  /** What the model reads. */
  readonly source: string;
  /** What the target must still read when the preview is written. */
  readonly expected: string;
  /** Set when an AI slash command opened the toolbar. */
  readonly ai: {
    readonly command: SilanAiCommand;
    readonly scope: "block" | "note";
    readonly blockId: string;
  } | null;
  readonly undo: (() => "undone" | "changed") | null;
}

interface RememberStatus {
  readonly selectionKey: string;
  readonly status: "loading" | "saved" | "error";
  readonly errorKind: RewriteErrorKind | null;
}

export function SilanSelectionActions({
  page,
  state,
  actions,
  environmentId,
  objectId,
  revision,
  onAskSilan,
}: {
  readonly page: NotePage;
  readonly state: FormatState;
  readonly actions: DocumentSelectionToolbarActions;
  readonly environmentId: EnvironmentId;
  readonly objectId: SilanWorkObjectId;
  readonly revision?: SilanRevision | undefined;
  readonly onAskSilan: (blockIds: readonly string[], promptText?: string) => void;
}) {
  const gt = useGT();
  const rewriteSelection = useAtomCommand(silan.notes.rewriteSelection, {
    reportFailure: false,
  });
  const rememberSelection = useAtomCommand(silan.notes.rememberSelection, {
    reportFailure: false,
  });
  const canRemember = useAtomValue(silan.notes.rememberSelection.permissionAtom(environmentId));
  const [morphState, setMorphState] = useState<RewriteMorph | null>(null);
  const [rememberState, setRememberState] = useState<RememberStatus | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [barHeight, setBarHeight] = useState(36);

  const selectionKey = state.ranges
    .map((range) => `${range.blockId}:${range.start}-${range.end}`)
    .join("|");
  const activeMorph = morphState?.selectionKey === selectionKey ? morphState : null;
  const activeRemember = rememberState?.selectionKey === selectionKey ? rememberState : null;
  const selectedText = extractSelectedText(page, state);
  const blockIds = [...new Set(state.ranges.map((range) => range.blockId))];

  const defaultTightenPrompt = gt("Tighten into one concise conclusion, keeping key order", {
    $context: "silan notes selection rewrite default prompt",
  });
  const defaultTonePrompt = gt("Rewrite in a calm, factual tone without filler", {
    $context: "silan notes selection rewrite default prompt",
  });
  const aiPrompt = (command: SilanAiCommand) =>
    command === "rewrite"
      ? gt("Rewrite this to read clearer and smoother, keeping the meaning", {
          $context: "silan notes ai slash command prompt",
        })
      : command === "expand"
        ? gt("Expand this with more detail and concrete points, keeping the voice", {
            $context: "silan notes ai slash command prompt",
          })
        : command === "summarize"
          ? gt("Summarize the key points in a few concise sentences", {
              $context: "silan notes ai slash command prompt",
            })
          : gt("Organize this into a concise bulleted list of key points", {
              $context: "silan notes ai slash command prompt",
            });
  const workingLabel = (morph: RewriteMorph) =>
    morph.ai?.command === "expand"
      ? gt("Expanding", { $context: "silan notes ai slash command status" })
      : morph.ai?.command === "summarize"
        ? gt("Summarizing", { $context: "silan notes ai slash command status" })
        : morph.ai?.command === "organize"
          ? gt("Organizing", { $context: "silan notes ai slash command status" })
          : gt("Rewriting", { $context: "silan notes selection rewrite status" });

  const errorMessage = (kind: RewriteErrorKind) =>
    kind === "unconfigured"
      ? gt("No model is configured. Pick one in Silan settings and try again.", {
          $context: "silan notes selection rewrite error",
        })
      : kind === "readOnly"
        ? gt("This note is read only.", { $context: "silan notes selection rewrite error" })
        : kind === "conflict"
          ? gt("This note changed while rewriting. Try again.", {
              $context: "silan notes selection rewrite error",
            })
          : kind === "denied"
            ? gt("You cannot edit this note.", {
                $context: "silan notes selection rewrite error",
              })
            : kind === "changed"
              ? gt("This text changed before it was replaced, so nothing was written. Try again.", {
                  $context: "silan notes selection rewrite error",
                })
              : kind === "undoChanged"
                ? gt(
                    "The text changed after the edit, so it was left as is. Use ⌘Z to step back.",
                    {
                      $context: "silan notes selection rewrite error",
                    },
                  )
                : gt("The rewrite did not complete. Try again.", {
                    $context: "silan notes selection rewrite error",
                  });

  const rememberErrorMessage = (kind: RewriteErrorKind) =>
    kind === "unconfigured" || kind === "readOnly"
      ? errorMessage(kind)
      : kind === "denied"
        ? gt("You cannot save memories here.", {
            $context: "silan notes selection remember error",
          })
        : gt("Could not save memory. Try again.", {
            $context: "silan notes selection remember error",
          });

  const dismiss = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    const written = activeMorph?.status === "applied" || activeMorph?.ai != null;
    setMorphState(null);
    setRememberState(null);
    // A written rewrite (or an AI line) has no selection left to give back.
    if (written) actions.close();
    else actions.restoreSelection();
  };

  const requestRemember = async () => {
    if (!selectedText.trim()) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setMorphState(null);
    setRememberState({ selectionKey, status: "loading", errorKind: null });
    const result = await rememberSelection(
      {
        environmentId,
        input: {
          objectId,
          ...(blockIds.length
            ? {
                blockIds: [
                  SilanNoteBlockId.make(blockIds[0]!),
                  ...blockIds.slice(1).map((id) => SilanNoteBlockId.make(id)),
                ] as NonNullable<SilanRewriteNoteSelectionInput["blockIds"]>,
              }
            : {}),
          selection: selectedText,
          ...(revision !== undefined ? { revision } : {}),
        },
      },
      { signal: controller.signal },
    );
    if (abortRef.current !== controller) return;
    abortRef.current = null;
    if (result._tag === "Success") {
      setRememberState((prev) =>
        prev && prev.selectionKey === selectionKey
          ? { ...prev, status: "saved", errorKind: null }
          : prev,
      );
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setRememberState((prev) =>
      prev && prev.selectionKey === selectionKey
        ? {
            ...prev,
            status: "error",
            errorKind: silanRewriteErrorKind(squashAtomCommandFailure(result)),
          }
        : prev,
    );
  };

  const requestRewrite = async (
    preset: SilanSelectionRewritePreset,
    instruction: string,
    key: string,
    source: string,
  ) => {
    setRememberState(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const result = await rewriteSelection(
      {
        environmentId,
        input: {
          objectId,
          ...(blockIds.length
            ? {
                blockIds: [
                  SilanNoteBlockId.make(blockIds[0]!),
                  ...blockIds.slice(1).map((id) => SilanNoteBlockId.make(id)),
                ] as NonNullable<SilanRewriteNoteSelectionInput["blockIds"]>,
              }
            : {}),
          selection: clampSilanAiSource(source),
          preset,
          ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
        },
      },
      { signal: controller.signal },
    );
    if (abortRef.current !== controller) return;
    abortRef.current = null;
    if (result._tag === "Success") {
      const preview = stripSilanAiMetaChatter(result.value.text);
      setMorphState((prev) =>
        prev && prev.selectionKey === selectionKey && prev.key === key
          ? { ...prev, status: "ready", preview, errorKind: null }
          : prev,
      );
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setMorphState((prev) =>
      prev && prev.selectionKey === selectionKey && prev.key === key
        ? {
            ...prev,
            status: "error",
            errorKind: silanRewriteErrorKind(squashAtomCommandFailure(result)),
          }
        : prev,
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the floating bar on Escape even while focus stays inside the contenteditable editor.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (activeMorph || activeRemember) {
          dismiss();
        } else {
          actions.close();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  const rememberSaved = activeRemember?.status === "saved";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-close the toolbar briefly after confirming a saved candidate memory.
  useEffect(() => {
    if (!rememberSaved) return;
    const timer = window.setTimeout(() => {
      setRememberState(null);
      actions.close();
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [actions, rememberSaved]);

  // Re-anchor on every size change so a long preview never covers the selection.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track the floating bar height for clamped positioning.
  useLayoutEffect(() => {
    const node = barRef.current;
    if (!node) return;
    const measure = () => {
      if (node.offsetHeight > 0) setBarHeight(node.offsetHeight);
    };
    measure();
    return observeResize(node, measure);
  }, []);

  const openMorph = (input: {
    readonly preset: SilanSelectionRewritePreset;
    readonly instruction: string;
    readonly source: string;
    readonly expected: string;
    readonly ai: RewriteMorph["ai"];
  }) => {
    const key = nextRewriteKey();
    setMorphState({
      selectionKey,
      key,
      preset: input.preset,
      instruction: input.instruction,
      appliedInstruction: input.instruction,
      status: "loading",
      preview: "",
      errorKind: null,
      source: input.source,
      expected: input.expected,
      ai: input.ai,
      undo: null,
    });
    queueMicrotask(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    void requestRewrite(input.preset, input.instruction, key, input.source);
  };

  const openPreset = (preset: SilanSelectionRewritePreset) =>
    openMorph({
      preset,
      instruction: preset === "tighten" ? defaultTightenPrompt : defaultTonePrompt,
      source: selectedText,
      expected: selectedText,
      ai: null,
    });

  // An AI slash command hands its request over with the toolbar: run it once.
  const startedAiRef = useRef<string | null>(null);
  const aiRequest = state.ai;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Start the request an AI slash command handed over as the toolbar appears, before the caret settles.
  useLayoutEffect(() => {
    if (!aiRequest || startedAiRef.current === aiRequest.id) return;
    startedAiRef.current = aiRequest.id;
    openMorph({
      preset: "custom",
      instruction: aiPrompt(aiRequest.command),
      source: aiRequest.source,
      expected: aiRequest.scope === "block" ? aiRequest.source : "",
      ai: { command: aiRequest.command, scope: aiRequest.scope, blockId: aiRequest.blockId },
    });
  }, [aiRequest, aiPrompt, openMorph, startedAiRef]);

  const regeneratePreview = () => {
    if (!activeMorph || activeMorph.status === "applied") return;
    const nextInstruction = activeMorph.instruction.trim() || activeMorph.appliedInstruction;
    const key = nextRewriteKey();
    // Asked again, the text is read as it is now: it may have changed since.
    const liveBlock = activeMorph.ai ? page.block_tree.by_id[activeMorph.ai.blockId] : undefined;
    const source = !activeMorph.ai
      ? selectedText
      : activeMorph.ai.scope === "block" && liveBlock
        ? inlinePlainText(liveBlock.content)
        : activeMorph.source;
    const expected = activeMorph.ai?.scope === "note" ? "" : source;
    setMorphState({
      ...activeMorph,
      key,
      instruction: nextInstruction,
      appliedInstruction: nextInstruction,
      status: "loading",
      errorKind: null,
      source,
      expected,
    });
    void requestRewrite(activeMorph.preset, nextInstruction, key, source);
  };

  // Guards a double press in the same tick, before the state update lands.
  const writingKeyRef = useRef<string | null>(null);
  const commitReplacement = () => {
    if (
      !activeMorph ||
      !canCommitSilanRewrite(activeMorph, writingKeyRef.current, activeMorph.key)
    ) {
      return;
    }
    writingKeyRef.current = activeMorph.key;
    const morph = activeMorph;
    const result = actions.applyRewrite({
      key: morph.key,
      text: morph.preview,
      expected: morph.expected,
    });
    if (result.status === "applied") {
      setMorphState({ ...morph, status: "applied", undo: result.undo, errorKind: null });
      return;
    }
    writingKeyRef.current = null;
    if (result.status === "duplicate") return;
    setMorphState({
      ...morph,
      status: "error",
      errorKind: result.status === "empty" ? "failed" : "changed",
    });
  };

  const undoReplacement = () => {
    if (!activeMorph || activeMorph.status !== "applied" || !activeMorph.undo) return;
    const outcome = activeMorph.undo();
    writingKeyRef.current = null;
    setMorphState(
      outcome === "undone"
        ? { ...activeMorph, status: "ready", undo: null, errorKind: null }
        : { ...activeMorph, status: "error", undo: null, errorKind: "undoChanged" },
    );
  };

  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 800 : window.innerHeight;
  const barWidth = activeMorph
    ? Math.min(428, viewportWidth - 24)
    : Math.min(468, viewportWidth - 24);
  const estimatedHeight = activeMorph ? Math.max(barHeight, 148) : 36;
  const { left: clampedLeft, top: clampedTop } = computeSelectionToolbarPosition({
    anchor: state.anchor,
    width: barWidth,
    height: estimatedHeight,
    viewportWidth,
    viewportHeight,
  });

  const snippet =
    selectedText.length > 52 ? `${selectedText.slice(0, 52).trimEnd()}…` : selectedText;
  const instructionDirty =
    activeMorph !== null && activeMorph.instruction.trim() !== activeMorph.appliedInstruction;
  const busy = activeMorph?.status === "loading";

  const node = (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={gt("Selection actions", { $context: "silan notes selection toolbar" })}
      data-testid="silan-selection-actions"
      data-pop-group="format"
      data-morphed={activeMorph ? "true" : undefined}
      style={{
        position: "fixed",
        left: `${clampedLeft}px`,
        top: `${clampedTop}px`,
        width: activeMorph ? `${barWidth}px` : undefined,
        zIndex: 60,
      }}
      className={cn(
        "bg-popover text-popover-foreground shadow-silan-overlay transition-[width,padding,border-radius] duration-150 ease-out motion-reduce:transition-none",
        activeMorph
          ? "rounded-xl p-3 text-xs"
          : "inline-flex h-8 items-center gap-1 rounded-lg px-1.5 text-xs",
      )}
      onPointerDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) {
          event.preventDefault();
        }
      }}
    >
      {!activeMorph && activeRemember ? (
        <div
          data-testid="silan-selection-remember-status"
          role="status"
          className="flex items-center gap-2 px-1"
        >
          {activeRemember.status === "loading" ? (
            <span className="text-muted-foreground">
              {gt("Remembering…", { $context: "silan notes selection remember status" })}
            </span>
          ) : activeRemember.status === "saved" ? (
            <span className="font-medium text-foreground">
              {gt("Added to pending", { $context: "silan notes selection remember status" })}
            </span>
          ) : (
            <>
              <span className="text-muted-foreground">
                {rememberErrorMessage(activeRemember.errorKind ?? "failed")}
              </span>
              <InlineButton tone="default" onClick={() => void requestRemember()}>
                {gt("Try again", { $context: "silan notes selection remember action" })}
              </InlineButton>
              <InlineButton tone="muted" onClick={dismiss}>
                {gt("Dismiss", { $context: "silan notes selection remember action" })}
              </InlineButton>
            </>
          )}
        </div>
      ) : !activeMorph ? (
        <>
          <button
            type="button"
            className="cursor-pointer rounded-md px-2 py-1 font-medium text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              actions.close();
              onAskSilan(blockIds);
            }}
          >
            {gt("Ask Silan", { $context: "silan notes selection bar" })}
          </button>
          <span aria-hidden="true" className="h-3.5 w-px bg-border" />
          {canRemember && selectedText.trim().length > 0 ? (
            <button
              type="button"
              className="cursor-pointer rounded-md px-2 py-1 text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void requestRemember()}
            >
              {gt("Remember this", { $context: "silan notes selection bar" })}
            </button>
          ) : null}
          <button
            type="button"
            className="cursor-pointer rounded-md px-2 py-1 text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => openPreset("tighten")}
          >
            {gt("Tighten", { $context: "silan notes selection bar" })}
          </button>
          <button
            type="button"
            className="cursor-pointer rounded-md px-2 py-1 text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => openPreset("tone")}
          >
            {gt("Adjust tone", { $context: "silan notes selection bar" })}
          </button>
          <button
            type="button"
            className="cursor-pointer rounded-md px-2 py-1 text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              actions.turnInto("todo");
              actions.close();
            }}
          >
            {gt("Turn into to-do", { $context: "silan notes selection bar" })}
          </button>
          <span aria-hidden="true" className="h-3.5 w-px bg-border" />
          <button
            type="button"
            aria-label={gt("Bold")}
            aria-pressed={state.marks.bold}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground",
              state.marks.bold && "bg-silan-row-on text-foreground",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.applyMark("bold", !state.marks.bold)}
          >
            <BoldIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={gt("Italic")}
            aria-pressed={state.marks.italic}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground",
              state.marks.italic && "bg-silan-row-on text-foreground",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.applyMark("italic", !state.marks.italic)}
          >
            <ItalicIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={gt("Inline code")}
            aria-pressed={state.marks.code}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground",
              state.marks.code && "bg-silan-row-on text-foreground",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.applyMark("code", !state.marks.code)}
          >
            <CodeIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={gt("Link")}
            aria-pressed={Boolean(state.link)}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground",
              state.link && "bg-silan-row-on text-foreground",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.openLink()}
          >
            <Link2Icon className="size-3.5" />
          </button>
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <div
            data-silan-notes-rename=""
            className="flex h-8 items-center gap-2 rounded-lg bg-muted px-2.5"
          >
            <input
              ref={inputRef}
              type="text"
              value={activeMorph.instruction}
              aria-label={gt("Rewrite instruction", {
                $context: "silan notes selection rewrite input",
              })}
              placeholder={gt("Rewrite instruction", {
                $context: "silan notes selection rewrite input",
              })}
              onChange={(event) =>
                setMorphState((prev) =>
                  prev ? { ...prev, instruction: event.target.value } : null,
                )
              }
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (activeMorph.status === "applied") {
                    dismiss();
                  } else if (instructionDirty || activeMorph.status === "error") {
                    regeneratePreview();
                  } else if (activeMorph.status === "ready") {
                    commitReplacement();
                  }
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  dismiss();
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-hidden placeholder:text-muted-foreground"
            />
            <span className="shrink-0 text-xs text-muted-foreground">
              {activeMorph.status === "loading"
                ? workingLabel(activeMorph)
                : activeMorph.status === "applied"
                  ? gt("Written", { $context: "silan notes selection rewrite status" })
                  : instructionDirty
                    ? gt("Press ⏎", { $context: "silan notes selection rewrite hint" })
                    : gt("Ready", { $context: "silan notes selection rewrite status" })}
            </span>
          </div>

          <div
            data-testid="silan-selection-preview"
            className="rounded-lg bg-muted px-2.5 py-2 leading-5 text-foreground"
          >
            {activeMorph.status === "error" && activeMorph.errorKind ? (
              <div className="text-xs text-muted-foreground">
                {errorMessage(activeMorph.errorKind)}
              </div>
            ) : (
              <>
                {snippet && activeMorph.status !== "applied" ? (
                  <div className="truncate text-xs text-muted-foreground line-through">
                    {snippet}
                  </div>
                ) : null}
                {activeMorph.status === "loading" ? (
                  <div
                    data-testid="silan-selection-rewrite-loading"
                    className="mt-1 text-xs text-muted-foreground"
                  >
                    {workingLabel(activeMorph)}
                  </div>
                ) : (
                  <div className="mt-1 whitespace-pre-wrap text-foreground">
                    {activeMorph.preview}
                  </div>
                )}
              </>
            )}
          </div>

          {activeMorph.status === "applied" ? (
            <div className="flex items-center gap-2 pt-0.5" data-testid="silan-selection-applied">
              <Button size="xs" variant="secondary" onClick={undoReplacement}>
                {gt("Undo", { $context: "silan notes selection rewrite undo" })}
              </Button>
              <InlineButton tone="muted" className="ms-auto" onClick={dismiss}>
                {gt("Done ⏎", { $context: "silan notes selection rewrite done" })}
              </InlineButton>
            </div>
          ) : (
            <div className="flex items-center gap-2 pt-0.5">
              <Button
                size="xs"
                variant="default"
                disabled={activeMorph.status !== "ready"}
                onClick={commitReplacement}
              >
                {activeMorph.ai?.scope === "note"
                  ? gt("Insert ⏎", { $context: "silan notes selection bar" })
                  : gt("Replace ⏎", { $context: "silan notes selection bar" })}
              </Button>
              <Button
                size="xs"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  if (instructionDirty || activeMorph.status === "error") {
                    regeneratePreview();
                  } else {
                    inputRef.current?.focus();
                    inputRef.current?.select();
                  }
                }}
              >
                {gt("Refine", { $context: "silan notes selection bar" })}
              </Button>
              <InlineButton tone="muted" onClick={dismiss}>
                {gt("Discard Esc", { $context: "silan notes selection bar" })}
              </InlineButton>
              <InlineButton
                tone="default"
                className="ms-auto"
                onClick={() => {
                  const promptText = `${activeMorph.instruction}\n\n${activeMorph.source}`;
                  abortRef.current?.abort();
                  abortRef.current = null;
                  setMorphState(null);
                  actions.close();
                  onAskSilan(blockIds, promptText);
                }}
              >
                {gt("Ask Silan", { $context: "silan notes selection bar" })}
              </InlineButton>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return typeof document === "undefined" ? node : createPortal(node, document.body);
}
