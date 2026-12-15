import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanRevision, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, BookOpenIcon, FileTextIcon, PencilIcon } from "lucide-react";

import { SilanQuarterGlyph } from "../../../silan/onboarding/SilanBrandMarks";
import { silanEnvironmentSearch } from "../../../silan/shell/silanSearch";
import { ThreadDetailsSection } from "../../chat/ThreadDetailsSection";
import { Button, InlineButton } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { formatShortSilanMonthDay, shortenSilanMemoryLabel } from "../SilanConversation.logic";
import { SilanPaperQuote } from "../SilanPaper";
import type { SilanTopicMemoryItem } from "../SilanRightPanel.logic";
import { TopicSectionHeading, TopicSectionLink } from "./TopicSectionHeading";

export interface TopicMemoryPauseEntry {
  readonly paused: boolean;
  readonly pending: boolean;
  readonly revision: SilanRevision;
}

export function TopicKnowledgeSection({
  explicitEnvironmentId,
  showUnderstanding,
  showMemoriesAndNotes,
  editable,
  canMutateMemory,
  activeUnderstandingCount,
  primaryUnderstanding,
  editingUnderstanding,
  understandingDraft,
  savingUnderstanding,
  understandingError,
  onStartEditUnderstanding,
  onCancelEditUnderstanding,
  onChangeUnderstandingDraft,
  onSaveUnderstanding,
  topicMemories,
  candidateMemoryCount,
  topicNotes,
  memoryPauseMap,
  onPauseMemory,
  onOpenNoteInPanel,
  onOpenMemoryPanel,
}: {
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly showUnderstanding: boolean;
  readonly showMemoriesAndNotes: boolean;
  readonly editable: boolean;
  readonly canMutateMemory: boolean;
  readonly activeUnderstandingCount: number;
  readonly primaryUnderstanding: SilanMemoryEntry | null;
  readonly editingUnderstanding: boolean;
  readonly understandingDraft: string;
  readonly savingUnderstanding: boolean;
  readonly understandingError: string | null;
  readonly onStartEditUnderstanding: () => void;
  readonly onCancelEditUnderstanding: () => void;
  readonly onChangeUnderstandingDraft: (value: string) => void;
  readonly onSaveUnderstanding: () => void;
  readonly topicMemories: ReadonlyArray<SilanTopicMemoryItem>;
  readonly candidateMemoryCount: number;
  readonly topicNotes: ReadonlyArray<SilanNotePage>;
  readonly memoryPauseMap: ReadonlyMap<SilanMemoryEntry["id"], TopicMemoryPauseEntry>;
  readonly onPauseMemory: (memory: SilanMemoryEntry) => void;
  readonly onOpenNoteInPanel: (pageId: SilanWorkObjectId, title?: string) => void;
  readonly onOpenMemoryPanel: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  return (
    <>
      {showUnderstanding ? (
        <ThreadDetailsSection
          headingId="silan-topic-understanding-heading"
          title={gt("Understanding")}
          actions={
            <div className="flex items-center gap-0.5">
              {activeUnderstandingCount > 1 ? (
                <button
                  type="button"
                  onClick={onOpenMemoryPanel}
                  className="cursor-pointer rounded-md px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-silan-row hover:text-foreground"
                >
                  {gt("All")}
                </button>
              ) : null}
              {editable && canMutateMemory && !editingUnderstanding ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt("Edit understanding")}
                        onClick={onStartEditUnderstanding}
                      >
                        <PencilIcon className="size-3" />
                      </Button>
                    }
                  />
                  <TooltipPopup side="left">{gt("Edit understanding")}</TooltipPopup>
                </Tooltip>
              ) : null}
            </div>
          }
        >
          {editingUnderstanding ? (
            <div className="flex flex-col gap-2 px-2.5 py-1">
              <Textarea
                rows={3}
                autoFocus
                maxLength={400}
                value={understandingDraft}
                aria-label={gt("Understanding")}
                onChange={(event) => onChangeUnderstandingDraft(event.target.value)}
              />
              {understandingError ? (
                <p role="alert" className="text-2xs text-destructive">
                  {understandingError}
                </p>
              ) : null}
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={savingUnderstanding}
                  onClick={onCancelEditUnderstanding}
                >
                  {gt("Cancel")}
                </Button>
                <Button
                  size="xs"
                  variant="default"
                  disabled={savingUnderstanding || understandingDraft.trim().length === 0}
                  onClick={onSaveUnderstanding}
                >
                  {gt("Save")}
                </Button>
              </div>
            </div>
          ) : (
            <p className="px-2.5 py-0.5 text-xs leading-5 text-foreground/90 wrap-anywhere">
              {primaryUnderstanding ? (
                primaryUnderstanding.body
              ) : (
                <span className="text-muted-foreground">
                  <T>No topic understanding recorded yet.</T>
                </span>
              )}
            </p>
          )}
        </ThreadDetailsSection>
      ) : null}

      {showMemoriesAndNotes ? (
        <ThreadDetailsSection
          headingId="silan-topic-memories-notes-heading"
          title={gt("Memory")}
          showHeading={false}
          data-testid="silan-topic-memory"
        >
          <TopicSectionHeading
            id="silan-topic-memories-notes-heading"
            icon={<SilanQuarterGlyph size={12} className="text-muted-foreground" />}
            label={gt("Memory")}
            count={topicMemories.length}
            attention={candidateMemoryCount > 0}
            attentionLabel={gt(
              "{count, plural, one {# memory waiting for review} other {# memories waiting for review}}",
              { count: candidateMemoryCount },
            )}
            action={<TopicSectionLink label={gt("Manage in panel")} onClick={onOpenMemoryPanel} />}
          />
          <div className="flex flex-col gap-0.5">
            {topicMemories.length === 0 && topicNotes.length === 0 ? (
              <p className="px-2.5 pb-0.5 text-xs leading-5 text-muted-foreground">
                {candidateMemoryCount > 0
                  ? gt(
                      "{count, plural, one {# memory from this topic is waiting for review.} other {# memories from this topic are waiting for review.}}",
                      { count: candidateMemoryCount },
                    )
                  : gt("No memory used in this topic yet.")}
              </p>
            ) : null}
            {topicMemories.map((item) => {
              const memory = item.memory;
              const dateLabel = item.createdAt ? formatShortSilanMonthDay(item.createdAt) : "";
              const shortLabel = shortenSilanMemoryLabel(item.text);
              const pauseState = memory ? memoryPauseMap.get(memory.id) : undefined;
              const isPaused = pauseState?.paused ?? (memory ? memory.status === "paused" : false);
              const isPending = pauseState?.pending ?? false;
              const keepActionVisible = isPaused || isPending;
              const canPauseRow = canMutateMemory && memory !== undefined;

              return (
                <div
                  key={item.id}
                  className="group/mem-row flex min-h-8 items-center gap-2 rounded-lg px-2.5 text-xs hover:bg-silan-row"
                >
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          onClick={() =>
                            void navigate({
                              to: "/her",
                              search: {
                                ...silanEnvironmentSearch(explicitEnvironmentId),
                                focus: `memory:${item.id}`,
                              },
                            })
                          }
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none"
                        />
                      }
                    >
                      <BookOpenIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="min-w-0 truncate text-foreground">{shortLabel}</span>
                    </TooltipTrigger>
                    <TooltipPopup side="top" className="max-w-64">
                      <SilanPaperQuote tone="ochre" className="text-xs leading-5">
                        {item.text}
                      </SilanPaperQuote>
                    </TooltipPopup>
                  </Tooltip>
                  {!keepActionVisible && dateLabel ? (
                    <span
                      data-silan-mono=""
                      className={
                        canPauseRow
                          ? "shrink-0 text-2xs text-muted-foreground group-hover/mem-row:hidden group-focus-within/mem-row:hidden"
                          : "shrink-0 text-2xs text-muted-foreground"
                      }
                    >
                      {dateLabel}
                    </span>
                  ) : null}
                  {canPauseRow ? (
                    <span
                      className={
                        keepActionVisible
                          ? "inline-flex shrink-0 items-center gap-2 text-2xs text-muted-foreground"
                          : "hidden shrink-0 items-center gap-2 text-2xs text-muted-foreground group-hover/mem-row:inline-flex group-focus-within/mem-row:inline-flex"
                      }
                    >
                      {isPaused ? <span>{gt("Paused")}</span> : null}
                      <InlineButton
                        tone="default"
                        disabled={isPending}
                        onClick={() => onPauseMemory(memory)}
                      >
                        {isPending
                          ? isPaused
                            ? gt("Resuming…")
                            : gt("Pausing…")
                          : isPaused
                            ? gt("Resume", { $context: "silan memory resume" })
                            : gt("Pause this memory")}
                      </InlineButton>
                    </span>
                  ) : null}
                </div>
              );
            })}

            {topicNotes.map((note) => {
              const noteTitle = note.title.trim() || gt("Untitled note");
              return (
                <div
                  key={note.id}
                  className="flex min-h-8 items-center gap-2 rounded-lg px-2.5 text-xs hover:bg-silan-row"
                >
                  <button
                    type="button"
                    onClick={() => onOpenNoteInPanel(note.id, noteTitle)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none"
                  >
                    <FileTextIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 truncate text-foreground">{noteTitle}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenNoteInPanel(note.id, noteTitle)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full bg-silan-accent-surface px-2 py-0.5 text-2xs font-medium text-primary"
                  >
                    <span>{gt("Panel")}</span>
                    <ArrowUpRightIcon aria-hidden="true" className="size-2.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </ThreadDetailsSection>
      ) : null}
    </>
  );
}
