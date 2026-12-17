import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import {
  SilanNoteBlockId,
  type SilanNoteBlock,
  type SilanNoteBlockData,
} from "@t3tools/contracts/silan/notes";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { BLOCK_ORDER_STEP, createBlock } from "@t3tools/notes/core/block-tree";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Textarea } from "../../../components/ui/textarea";
import { cn, randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { openSilanNote } from "../../shell/silanNavigation";
import { extractBotCommandErrorMessage, silanBots, useBotSkillNote } from "../botOperations";
import { BotMemoriesReadSection } from "./BotMemoriesReadSection";
import {
  buildBotInstructionsUpdateChange,
  buildSkillNoteBlockDeleteMutation,
  buildSkillNoteBlockEditMutation,
  extractSkillNoteBlockPlainText,
  shouldSubmitBotSkillNoteKeyDown,
  skillNoteBlockRepeatsInstructions,
} from "../botState.logic";

export function BotSkillsAndNotesTab({
  environmentId,
  explicitEnvironmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly bot: SilanBotRosterEntry;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const noteQuery = useBotSkillNote(environmentId, bot.skillNoteId);
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateNotes = useAtomCommand(silan.notes.mutate, { reportFailure: false });

  const [newRuleText, setNewRuleText] = useState("");
  const [editingInstructions, setEditingInstructions] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState("");
  const [editingBlockId, setEditingBlockId] = useState<SilanNoteBlock["id"] | null>(null);
  const [editingBlockDraft, setEditingBlockDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const blocks: ReadonlyArray<Extract<SilanNoteBlock, { data: SilanNoteBlockData }>> = (
    noteQuery.data?.blocks ?? []
  )
    .filter(
      (block): block is Extract<SilanNoteBlock, { data: SilanNoteBlockData }> =>
        block.data !== null,
    )
    .sort((left, right) => left.data.order - right.data.order)
    .filter(
      (block) =>
        !skillNoteBlockRepeatsInstructions(
          extractSkillNoteBlockPlainText(block.data),
          bot.instructions,
        ),
    );

  const handleEnsureNote = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          ensureSkillNote: true,
        },
      },
    });
    setSubmitting(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setErrorMessage(err);
  };

  const handleOpenInNotes = () => {
    if (!bot.skillNoteId) return;
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId: bot.skillNoteId,
    });
  };

  const handleSaveInstructions = async (nextInstructions: string) => {
    if (submitting) return;
    const change = buildBotInstructionsUpdateChange({
      botId: bot.id,
      expectedRevision: bot.revision,
      currentInstructions: bot.instructions,
      nextInstructions,
    });
    if (change === null) {
      setEditingInstructions(false);
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change,
      },
    });
    setSubmitting(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    setEditingInstructions(false);
  };

  const handleSaveBlockEdit = async (
    block: Extract<SilanNoteBlock, { data: SilanNoteBlockData }>,
  ) => {
    if (submitting || !bot.skillNoteId || noteQuery.data === null) return;
    const mutation = buildSkillNoteBlockEditMutation({
      objectId: bot.skillNoteId,
      expectedRevision: noteQuery.data.page.revision,
      block,
      nextText: editingBlockDraft,
    });
    if (mutation === null) {
      setEditingBlockId(null);
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    const noteRes = await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [mutation],
      },
    });
    setSubmitting(false);
    if (!AsyncResult.isSuccess(noteRes)) {
      setErrorMessage(gt("Could not save note entry. Refresh and try again."));
      return;
    }
    setEditingBlockId(null);
    noteQuery.refresh();
  };

  const handleDeleteBlock = async (blockId: SilanNoteBlock["id"]) => {
    if (submitting || !bot.skillNoteId || noteQuery.data === null) return;
    setSubmitting(true);
    setErrorMessage(null);
    const mutation = buildSkillNoteBlockDeleteMutation({
      objectId: bot.skillNoteId,
      expectedRevision: noteQuery.data.page.revision,
      blockId,
    });
    const noteRes = await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [mutation],
      },
    });
    setSubmitting(false);
    if (!AsyncResult.isSuccess(noteRes)) {
      setErrorMessage(gt("Could not delete note entry. Refresh and try again."));
      return;
    }
    if (editingBlockId === blockId) {
      setEditingBlockId(null);
    }
    noteQuery.refresh();
  };

  const handleAddRuleBlock = async () => {
    const trimmed = newRuleText.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);

    let targetNoteId = bot.skillNoteId;
    let expectedRevision = noteQuery.data?.page.revision ?? null;

    if (!targetNoteId) {
      const createdRes = await mutateBot({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "update",
            botId: bot.id,
            expectedRevision: bot.revision,
            ensureSkillNote: true,
          },
        },
      });
      const err = extractBotCommandErrorMessage(createdRes, gt);
      if (err !== null || !AsyncResult.isSuccess(createdRes)) {
        setSubmitting(false);
        setErrorMessage(err ?? gt("Could not create skill note."));
        return;
      }
      targetNoteId = createdRes.value.createdSkillNoteId ?? createdRes.value.bot.skillNoteId;
      expectedRevision = 1 as never;
    }

    if (!targetNoteId || expectedRevision === null) {
      setSubmitting(false);
      noteQuery.refresh();
      return;
    }

    const lastOrder = blocks.length > 0 ? blocks[blocks.length - 1]!.data.order : 0;
    const rawBlock = createBlock(randomUUID(), "bullet", {
      order: lastOrder + BLOCK_ORDER_STEP,
      content: [{ type: "text", text: trimmed }] as never,
    });

    const noteRes = await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [
          {
            action: "edit",
            objectId: targetNoteId,
            expectedRevision,
            blocks: [
              {
                action: "put",
                block: {
                  ...rawBlock,
                  id: SilanNoteBlockId.make(rawBlock.id),
                  parent_id: null,
                } as unknown as SilanNoteBlockData,
              },
            ],
          },
        ],
      },
    });
    setSubmitting(false);
    if (!AsyncResult.isSuccess(noteRes)) {
      setErrorMessage(gt("Could not save note entry. Refresh and try again."));
      return;
    }
    setNewRuleText("");
    noteQuery.refresh();
  };

  return (
    <section
      data-testid="bot-living-skill-note"
      aria-label={gt("Rules & learned skills")}
      className="flex flex-col gap-3.5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/70 pb-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-sm leading-5.5 font-medium tracking-tight text-foreground">
            {gt("Rules & learned skills")}
          </h2>
          <span className="text-xs font-normal text-muted-foreground">
            {gt("Preserved across engines")}
          </span>
        </div>
        {bot.skillNoteId ? (
          <button
            type="button"
            onClick={handleOpenInNotes}
            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            {gt("Open in Notes")}
            <ArrowUpRightIcon className="size-3.5" />
          </button>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={submitting}
            onClick={() => void handleEnsureNote()}
          >
            <PlusIcon className="size-3.5" />
            {gt("Create skill note")}
          </Button>
        )}
      </div>

      {editingInstructions ? (
        <div
          data-silan-bot-mist=""
          data-testid="bot-standing-instructions"
          className="flex flex-col gap-2.5 rounded-lg px-3.5 py-3"
        >
          <div className="text-xs font-medium text-muted-foreground">
            {gt("Standing instructions")}
          </div>
          <Textarea
            rows={3}
            value={instructionsDraft}
            aria-label={gt("Standing instructions")}
            disabled={submitting}
            onChange={(event) => setInstructionsDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setEditingInstructions(false);
              }
            }}
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              size="xs"
              variant="ghost"
              disabled={submitting}
              onClick={() => setEditingInstructions(false)}
            >
              {gt("Cancel")}
            </Button>
            <Button
              size="xs"
              variant="default"
              disabled={submitting}
              onClick={() => void handleSaveInstructions(instructionsDraft)}
            >
              {gt("Save")}
            </Button>
          </div>
        </div>
      ) : bot.instructions.trim().length > 0 ? (
        <div
          data-silan-bot-mist=""
          data-testid="bot-standing-instructions"
          className="group rounded-lg px-3.5 py-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-muted-foreground">
              {gt("Standing instructions")}
            </div>
            <div className="flex items-center gap-1 opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none">
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={submitting}
                aria-label={gt("Edit standing instructions")}
                onClick={() => {
                  setInstructionsDraft(bot.instructions);
                  setEditingInstructions(true);
                }}
              >
                <PencilIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={submitting}
                aria-label={gt("Delete standing instructions")}
                onClick={() => void handleSaveInstructions("")}
              >
                <Trash2Icon className="size-3.5 text-muted-foreground" />
              </Button>
            </div>
          </div>
          <p className="mt-1 text-sm leading-6 font-normal whitespace-pre-wrap text-foreground">
            {bot.instructions}
          </p>
        </div>
      ) : (
        <div className="flex justify-start">
          <Button
            size="xs"
            variant="ghost"
            disabled={submitting}
            onClick={() => {
              setInstructionsDraft("");
              setEditingInstructions(true);
            }}
          >
            <PlusIcon className="size-3.5" />
            {gt("Add standing instructions")}
          </Button>
        </div>
      )}

      {noteQuery.isPending && blocks.length === 0 ? (
        <p className="py-1 text-xs text-muted-foreground">{gt("Loading skill note…")}</p>
      ) : blocks.length === 0 ? (
        <p className="py-1 text-xs leading-5 text-muted-foreground">
          {gt("No skill entries yet.")}
        </p>
      ) : (
        <div className="flex flex-col divide-y divide-border/60">
          {blocks.map((block) => {
            const text = extractSkillNoteBlockPlainText(block.data);
            if (!text && block.data.kind !== "divider") return null;
            if (block.data.kind === "divider") {
              return <hr key={block.id} className="border-border/60" />;
            }

            const isBotAuthored = block.botAuthorId !== undefined;
            const isSilanAuthored = !isBotAuthored && block.updatedBy.actor === "silan";
            const isEditingBlock = editingBlockId === block.id;

            const isHeading =
              block.data.kind === "heading1" ||
              block.data.kind === "heading2" ||
              block.data.kind === "heading3";
            return (
              <div
                key={block.id}
                data-testid={`bot-skill-block-${block.id}`}
                data-silan-note-origin={
                  isBotAuthored ? "bot" : isSilanAuthored ? "silan" : undefined
                }
                className="group flex items-start justify-between gap-2 py-2.5 text-sm leading-6 font-normal text-foreground"
              >
                <div className="min-w-0 flex-1">
                  {isEditingBlock ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-44 flex-1">
                        <Input
                          size="sm"
                          value={editingBlockDraft}
                          aria-label={gt("Edit rule")}
                          disabled={submitting}
                          onChange={(event) => setEditingBlockDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault();
                              setEditingBlockId(null);
                              return;
                            }
                            if (
                              shouldSubmitBotSkillNoteKeyDown({
                                key: event.key,
                                shiftKey: event.shiftKey,
                                isComposing: event.nativeEvent.isComposing,
                                keyCode: event.keyCode,
                              })
                            ) {
                              event.preventDefault();
                              void handleSaveBlockEdit(block);
                            }
                          }}
                        />
                      </div>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={submitting}
                        onClick={() => setEditingBlockId(null)}
                      >
                        {gt("Cancel")}
                      </Button>
                      <Button
                        size="xs"
                        variant="default"
                        disabled={submitting}
                        onClick={() => void handleSaveBlockEdit(block)}
                      >
                        {gt("Save")}
                      </Button>
                    </div>
                  ) : (
                    <p
                      data-silan-display={isHeading ? "" : undefined}
                      className={cn(isHeading ? "text-sm leading-5.5 font-medium" : "")}
                    >
                      {text}
                    </p>
                  )}
                  {isBotAuthored ? (
                    <span className="mt-1 inline-flex items-center rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs font-medium text-primary">
                      {gt("Learned by the Bot")}
                    </span>
                  ) : isSilanAuthored ? (
                    <span className="mt-1 inline-flex items-center rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs font-normal text-muted-foreground">
                      {gt("Added by Silan")}
                    </span>
                  ) : null}
                </div>

                {!isEditingBlock && noteQuery.data !== null ? (
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={submitting}
                      aria-label={gt("Edit rule")}
                      onClick={() => {
                        setEditingBlockId(block.id);
                        setEditingBlockDraft(text);
                      }}
                    >
                      <PencilIcon className="size-3.5" />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={submitting}
                      aria-label={gt("Delete rule")}
                      onClick={() => void handleDeleteBlock(block.id)}
                    >
                      <Trash2Icon className="size-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex items-center gap-2 pt-0.5">
        <Input
          size="sm"
          value={newRuleText}
          onChange={(event) => setNewRuleText(event.target.value)}
          onKeyDown={(event) => {
            if (
              shouldSubmitBotSkillNoteKeyDown({
                key: event.key,
                shiftKey: event.shiftKey,
                isComposing: event.nativeEvent.isComposing,
                keyCode: event.keyCode,
              })
            ) {
              event.preventDefault();
              void handleAddRuleBlock();
            }
          }}
          placeholder={gt("Add a rule, pitfall, or convention to its skill note…")}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={submitting || newRuleText.trim().length === 0}
          onClick={() => void handleAddRuleBlock()}
        >
          <PlusIcon className="size-3.5" />
          {gt("Add note")}
        </Button>
      </div>

      <BotMemoriesReadSection
        environmentId={environmentId}
        explicitEnvironmentId={explicitEnvironmentId}
        botId={bot.id}
      />
    </section>
  );
}
