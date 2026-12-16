import {
  SILAN_RECEIPT_UNDO_WINDOW_MS,
  applyInlineCardAction,
  createInlineCardState,
  promptVariantBinding,
  resolvePromptVariant,
  type SilanCompiledBlock,
  type SilanInlineCardAction,
  type SilanInlineCardState,
} from "@silan/stream/headless";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry, SilanMemoryEntryChange } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type {
  SilanArtifactCardBlock,
  SilanCompareTableBlock,
  SilanInlineActionRowBlock,
  SilanPromptCardBlock,
  SilanReentryBriefCardBlock,
  SilanStreamBlock,
} from "@t3tools/contracts/silan/streamBlocks";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { T, useGT } from "gt-react";
import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { PierreEntryIcon } from "../../../components/chat/PierreEntryIcon";
import { Button, InlineButton } from "../../../components/ui/button";
import { Switch } from "../../../components/ui/switch";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { useRenderedAppearance } from "../../../hooks/useTheme";
import { randomUUID } from "../../../lib/utils";
import type { SilanWorkSubtab } from "../../../rightPanelStore";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  choiceLetter,
  inlineRowBody,
  inlineRowInitialChecked,
  planComparePickMemory,
  planInlineRowMemory,
  planSilanReplyParts,
  resolveArtifactTarget,
} from "./silanOpenUiBlocks.logic";
import "./silanOpenUiBlocks.css";

export interface SilanOpenUiActions {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly spaceId: SilanSpaceId | null;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly canMutateMemory: boolean;
  /** Null when this reply can no longer answer: an older turn, a running turn, or no permission. */
  readonly onSendReply: ((text: string) => Promise<boolean>) | null;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork, subtab?: SilanWorkSubtab) => void;
}

const SilanOpenUiActionsContext = createContext<SilanOpenUiActions | null>(null);
export const SilanOpenUiActionsProvider = SilanOpenUiActionsContext.Provider;

/** Renders reply markdown with its one inline card; replies without OpenUI render exactly as before. */
export function SilanReplyBody({
  text,
  streaming,
  renderMarkdown,
}: {
  readonly text: string;
  readonly streaming: boolean;
  readonly renderMarkdown: (markdown: string, streaming: boolean) => ReactNode;
}) {
  const parts = planSilanReplyParts(text, streaming);
  if (!parts) return <Fragment key="md-0">{renderMarkdown(text, streaming)}</Fragment>;
  const lastIndex = parts.length - 1;
  return (
    <>
      {parts.map((part, index) =>
        part.kind === "markdown" ? (
          <Fragment key={part.key}>
            {renderMarkdown(part.text, streaming && index === lastIndex)}
          </Fragment>
        ) : (
          <div key={part.key} data-silan-oui-slot="" style={{ minHeight: part.minHeight }}>
            {part.kind === "pending" ? (
              <div data-silan-oui-pending="" aria-busy="true">
                <T>Preparing a card…</T>
              </div>
            ) : (
              <SilanOpenUiBlockRenderer block={part.block} compiled={part.compiled} />
            )}
          </div>
        ),
      )}
    </>
  );
}

function SilanOpenUiBlockRenderer({
  block,
  compiled,
}: {
  readonly block: SilanStreamBlock;
  readonly compiled: SilanCompiledBlock;
}) {
  const actions = useContext(SilanOpenUiActionsContext);
  switch (block.kind) {
    case "PromptCard":
      return <PromptCard block={block} compiled={compiled} actions={actions} />;
    case "CompareTable":
      return <CompareTable block={block} compiled={compiled} actions={actions} />;
    case "InlineActionRow":
      return <InlineActionRow block={block} compiled={compiled} actions={actions} />;
    case "ArtifactCard":
      return <ArtifactCard block={block} actions={actions} />;
    case "ReentryBriefCard":
      return <ReentryBriefCard block={block} actions={actions} />;
  }
}

/**
 * Card state plus the grace window: confirming shows the receipt with Undo and runs the
 * action once the window passes. A card unmounted mid-window still runs what it promised.
 */
function useGraceCard(compiled: SilanCompiledBlock) {
  const [state, dispatch] = useReducer(
    (current: SilanInlineCardState, action: SilanInlineCardAction) =>
      applyInlineCardAction(current, action),
    compiled,
    createInlineCardState,
  );
  const pending = useRef<{ readonly timer: number; readonly run: () => void } | null>(null);

  const confirm = (id: string | undefined, run: () => void) => {
    if (state.phase !== "open") return;
    dispatch({ type: "confirm", id });
    const fire = () => {
      pending.current = null;
      dispatch({ type: "commit" });
      run();
    };
    pending.current = { timer: window.setTimeout(fire, SILAN_RECEIPT_UNDO_WINDOW_MS), run: fire };
  };
  const undo = () => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    dispatch({ type: "undo" });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flushes a confirmed action whose grace timer would otherwise die with the card
  useEffect(
    () => () => {
      const queued = pending.current;
      if (!queued) return;
      window.clearTimeout(queued.timer);
      queued.run();
    },
    [],
  );
  return { state, dispatch, confirm, undo };
}

function useMemoryChange(actions: SilanOpenUiActions | null) {
  const mutate = useAtomCommand(silan.mutateMemoryEntry, { reportFailure: false });
  return async (change: SilanMemoryEntryChange): Promise<boolean> => {
    if (!actions?.canMutateMemory) return false;
    const result = await mutate({
      environmentId: actions.environmentId,
      input: { commandId: CommandId.make(randomUUID()), change },
    });
    return result._tag === "Success";
  };
}

function Receipt({
  children,
  onUndo,
  failed,
}: {
  readonly children: ReactNode;
  readonly onUndo?: (() => void) | undefined;
  readonly failed?: string | null | undefined;
}) {
  return (
    <div data-silan-oui-receipt="" role="status">
      <span className="min-w-0 truncate">{children}</span>
      {onUndo ? (
        <InlineButton tone="muted" onClick={onUndo}>
          <T>Undo</T>
        </InlineButton>
      ) : null}
      {failed ? (
        <span role="alert" className="text-destructive-foreground">
          {failed}
        </span>
      ) : null}
    </div>
  );
}

function PromptCard({
  block,
  compiled,
  actions,
}: {
  readonly block: SilanPromptCardBlock;
  readonly compiled: SilanCompiledBlock;
  readonly actions: SilanOpenUiActions | null;
}) {
  const gt = useGT();
  const { copyToClipboard } = useCopyToClipboard();
  const { state, dispatch, confirm, undo } = useGraceCard(compiled);
  const [failed, setFailed] = useState<string | null>(null);
  const binding = promptVariantBinding(compiled);
  const variant = resolvePromptVariant(compiled, state.variables);
  const variants = block.variants ?? [];
  const choices = block.choices ?? [];
  const selectedChoice = choices.find((choice) => choice.id === state.selectedId);
  const send = actions?.onSendReply ?? null;
  const confirmLabel = block.confirmLabel ?? gt("Confirm", { $context: "silan inline card" });

  if (state.phase !== "open") {
    const picked = selectedChoice?.label ?? variant?.label;
    return (
      <Receipt onUndo={state.phase === "committed" ? undefined : undo} failed={failed}>
        {state.phase === "dismissed"
          ? (block.cancelLabel ?? gt("Dismissed", { $context: "silan inline card receipt" }))
          : picked
            ? `${confirmLabel} · ${picked}`
            : confirmLabel}
      </Receipt>
    );
  }

  const onConfirm = () => {
    if (variant) copyToClipboard(variant.preview, undefined);
    const reply = selectedChoice
      ? gt("I choose “{label}”.", { label: selectedChoice.label })
      : variant
        ? gt("Confirmed: {action}, using the “{label}” version:\n\n{text}", {
            action: confirmLabel,
            label: variant.label,
            text: variant.preview,
          })
        : gt("Confirmed: {action}.", { action: confirmLabel });
    confirm(selectedChoice?.id ?? variant?.id, () => {
      void send?.(reply).then((sent) => {
        if (!sent) setFailed(gt("Not sent. Reply in the composer instead."));
      });
    });
  };

  return (
    <section data-silan-oui-card="prompt" aria-label={block.question}>
      <p data-silan-oui-title="">{block.question}</p>
      {block.summary ? <p data-silan-oui-summary="">{block.summary}</p> : null}
      {binding && variants.length > 1 ? (
        <div data-silan-oui-tabs="" role="tablist">
          {variants.map((option) => (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={option.id === variant?.id}
              onClick={() => dispatch({ type: "setVariable", name: binding, value: option.id })}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
      {variant ? <p data-silan-oui-preview="">{variant.preview}</p> : null}
      {choices.length > 0 ? (
        <div data-silan-oui-choices="" role="radiogroup">
          {choices.map((choice) => (
            <button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={choice.id === state.selectedId}
              onClick={() => dispatch({ type: "select", id: choice.id })}
            >
              <span>{choice.label}</span>
              {choice.detail ? <span data-silan-oui-muted="">{choice.detail}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      <div data-silan-oui-actions="">
        <Button
          type="button"
          size="sm"
          variant="ghost-muted"
          onClick={() => dispatch({ type: "dismiss" })}
        >
          {block.cancelLabel ?? gt("Not now", { $context: "silan inline card cancel" })}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={send === null || (choices.length > 0 && !selectedChoice)}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </section>
  );
}

function CompareTable({
  block,
  compiled,
  actions,
}: {
  readonly block: SilanCompareTableBlock;
  readonly compiled: SilanCompiledBlock;
  readonly actions: SilanOpenUiActions | null;
}) {
  const gt = useGT();
  const { state, confirm, undo } = useGraceCard(compiled);
  const saveMemory = useMemoryChange(actions);
  const [outcome, setOutcome] = useState<{ saved: boolean; failed: string | null } | null>(null);
  const selectable = block.selectable !== false && actions !== null;
  const pickedIndex = block.options.findIndex((option) => option.id === state.selectedId);
  const picked = block.options[pickedIndex];

  const pick = (optionId: string, index: number) => {
    if (!actions) return;
    const option = block.options[index]!;
    const send = actions.onSendReply;
    confirm(optionId, () => {
      const change = planComparePickMemory({
        block,
        optionId,
        conversationId: actions.conversationId,
        spaceId: actions.spaceId,
        canMutateMemory: actions.canMutateMemory,
      });
      void (async () => {
        const saved = change ? await saveMemory(change) : false;
        const letter = choiceLetter(index);
        const reply = saved
          ? gt("I pick option {letter} ({label}). Already saved to this Space: {summary}", {
              letter,
              label: option.label,
              summary: option.preferenceSummary ?? option.label,
            })
          : gt("I pick option {letter} ({label}).", { letter, label: option.label });
        const sent = send ? await send(reply) : true;
        setOutcome({
          saved,
          failed:
            change && !saved
              ? gt("Could not save the preference.")
              : sent
                ? null
                : gt("Not sent. Reply in the composer instead."),
        });
      })();
    });
  };

  return (
    <section data-silan-oui-card="compare" aria-label={block.title}>
      <p data-silan-oui-title="">
        {block.title}
        <span data-silan-oui-muted=""> · {block.axis}</span>
      </p>
      <div data-silan-oui-table-scroll="">
        <table data-silan-oui-table="">
          <thead>
            <tr>
              <td />
              {block.options.map((option, index) => (
                <th key={option.id} scope="col" data-picked={index === pickedIndex || undefined}>
                  {option.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rowLabels.map((row, rowIndex) => (
              <tr key={row}>
                <th scope="row">{row}</th>
                {block.options.map((option, index) => (
                  <td key={option.id} data-picked={index === pickedIndex || undefined}>
                    {option.cells[rowIndex] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {state.phase === "open" && selectable ? (
        <div data-silan-oui-picks="">
          {block.options.map((option, index) => (
            <Button
              key={option.id}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => pick(option.id, index)}
            >
              {gt("Pick {letter}", { letter: choiceLetter(index), $context: "silan compare pick" })}
            </Button>
          ))}
        </div>
      ) : null}
      {state.phase !== "open" && picked ? (
        <Receipt onUndo={state.phase === "grace" ? undo : undefined} failed={outcome?.failed}>
          {outcome?.saved
            ? gt("Picked {label} · saved as this Space's preference", { label: picked.label })
            : gt("Picked {label}", { label: picked.label })}
        </Receipt>
      ) : null}
    </section>
  );
}

function InlineActionRow({
  block,
  compiled,
  actions,
}: {
  readonly block: SilanInlineActionRowBlock;
  readonly compiled: SilanCompiledBlock;
  readonly actions: SilanOpenUiActions | null;
}) {
  const gt = useGT();
  const { state, confirm, undo } = useGraceCard(compiled);
  const saveMemory = useMemoryChange(actions);
  const [checked, setChecked] = useState(() =>
    inlineRowInitialChecked(block, actions?.memories ?? []),
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const body = inlineRowBody(block);

  const applyMemory = async (next: boolean): Promise<boolean> => {
    if (!actions) return false;
    const change = planInlineRowMemory({
      block,
      checked: next,
      memories: actions.memories,
      conversationId: actions.conversationId,
      spaceId: actions.spaceId,
    });
    return change ? saveMemory(change) : true;
  };

  const toggle = async (next: boolean) => {
    setChecked(next);
    setBusy(true);
    setFailed(null);
    const ok = await applyMemory(next);
    setBusy(false);
    if (!ok) {
      setChecked(!next);
      setFailed(gt("Could not update the rule."));
    }
  };

  const run = () => {
    if (!actions) return;
    if (block.actionKind === "openNote") {
      const note = actions.notes.find(
        (candidate) => candidate.title.trim().toLowerCase() === body.trim().toLowerCase(),
      );
      actions.onOpenNotes(note?.id, note?.title ?? body);
      return;
    }
    const send = actions.onSendReply;
    confirm(undefined, () => {
      void (
        block.actionKind === "reply" ? (send?.(body) ?? Promise.resolve(false)) : applyMemory(true)
      ).then((ok) => {
        if (!ok) setFailed(gt("That did not go through. Try again from the composer."));
      });
    });
  };

  const canAct =
    actions !== null &&
    (block.actionKind === "openNote" ||
      (block.actionKind === "reply" ? actions.onSendReply !== null : actions.canMutateMemory));

  return (
    <div data-silan-oui-card="row">
      <div className="min-w-0 flex-1">
        <p data-silan-oui-row-label="">{block.label}</p>
        {block.detail ? <p data-silan-oui-muted="">{block.detail}</p> : null}
      </div>
      {block.actionKind === "toggleRule" ? (
        <Switch
          size="sm"
          checked={checked}
          disabled={!actions?.canMutateMemory || busy}
          aria-label={block.label}
          onCheckedChange={(next) => void toggle(next)}
        />
      ) : state.phase === "open" ? (
        <Button type="button" size="xs" variant="outline" disabled={!canAct} onClick={run}>
          {block.actionLabel ??
            (block.actionKind === "openNote"
              ? gt("Open", { $context: "silan inline row open note" })
              : block.actionKind === "reply"
                ? gt("Send", { $context: "silan inline row reply" })
                : gt("Save to memory", { $context: "silan inline row save" }))}
        </Button>
      ) : (
        <Receipt onUndo={state.phase === "grace" ? undo : undefined}>
          {block.actionKind === "reply"
            ? gt("Sent", { $context: "silan inline row receipt" })
            : gt("Saved to memory", { $context: "silan inline row receipt" })}
        </Receipt>
      )}
      {failed ? (
        <span role="alert" data-silan-oui-muted="">
          {failed}
        </span>
      ) : null}
    </div>
  );
}

function ArtifactCard({
  block,
  actions,
}: {
  readonly block: SilanArtifactCardBlock;
  readonly actions: SilanOpenUiActions | null;
}) {
  const gt = useGT();
  const theme = useRenderedAppearance();
  const [undoRequested, setUndoRequested] = useState(false);
  const target = actions ? resolveArtifactTarget(block, actions.notes, actions.works) : null;
  const open = () => {
    if (!actions || !target) return;
    if (target.kind === "work") actions.onOpenWorkInPanel(target.work, "diff");
    else if (target.kind === "note") actions.onOpenNotes(target.note.id, target.note.title);
    else actions.onOpenNotes(undefined, target.title);
  };
  const reversible = block.changeKind === "reversibleApplied";
  const noteName = block.noteTitle ?? block.title;
  const send = actions?.onSendReply ?? null;
  const requestUndo = () => {
    if (!send) return;
    setUndoRequested(true);
    const reply =
      block.reversibleNoteRevision === undefined
        ? gt("Undo your edit to “{title}”.", { title: noteName })
        : gt("Undo your edit to “{title}” (revision {revision}).", {
            title: noteName,
            revision: block.reversibleNoteRevision,
          });
    void send(reply).then((sent) => {
      if (!sent) setUndoRequested(false);
    });
  };

  const iconPath = (() => {
    const trimmedPath = block.filePath?.trim();
    if (trimmedPath) return trimmedPath;
    const trimmedNote = noteName.trim();
    return /\.[a-z0-9]{1,10}$/i.test(trimmedNote) ? trimmedNote : `${trimmedNote || "note"}.md`;
  })();

  return (
    <div className="flex flex-col gap-1.5">
      <div data-silan-artifact-card="" data-silan-oui-artifact="">
        <div className="flex min-w-0 items-center gap-2.5">
          <PierreEntryIcon pathValue={iconPath} kind="file" theme={theme} className="size-4.5" />
          <div className="min-w-0">
            <p className="truncate text-sm leading-5 font-medium text-foreground">{block.title}</p>
            <p className="truncate text-xs leading-4.5 text-muted-foreground tabular-nums">
              {block.summary}
              {block.lineCount !== undefined
                ? ` · ${gt("{count, plural, one {# line} other {# lines}}", { count: block.lineCount })}`
                : null}
            </p>
          </div>
        </div>
        {target ? (
          <button type="button" data-silan-artifact-btn="ghost" onClick={open}>
            <T>Open</T>
          </button>
        ) : null}
      </div>
      {reversible ? (
        <div data-silan-oui-applied="" role="status">
          <span className="min-w-0 truncate">
            {undoRequested
              ? gt("Asked Silan to undo the edit to “{title}”", { title: noteName })
              : gt("Applied to “{title}” · review it in the panel", { title: noteName })}
          </span>
          {!undoRequested && send ? (
            <InlineButton tone="muted" onClick={requestUndo}>
              <T>Undo</T>
            </InlineButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ReentryBriefCard({
  block,
  actions,
}: {
  readonly block: SilanReentryBriefCardBlock;
  readonly actions: SilanOpenUiActions | null;
}) {
  const [sent, setSent] = useState(false);
  const send = actions?.onSendReply ?? null;
  const label = block.primaryActionLabel;
  return (
    <section data-silan-oui-card="reentry">
      <p>{block.owed}</p>
      <p>{block.dueOrArrived}</p>
      <p>{block.awaitingDecision}</p>
      {label ? (
        <div data-silan-oui-actions="">
          <Button
            type="button"
            size="sm"
            disabled={send === null || sent}
            onClick={() => {
              setSent(true);
              void send?.(label).then((ok) => {
                if (!ok) setSent(false);
              });
            }}
          >
            {label}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
