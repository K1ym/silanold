import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type {
  SilanConversation,
  SilanConversationId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  CircleIcon,
  FileCodeIcon,
  FileTextIcon,
  FolderKanbanIcon,
  GlobeIcon,
  SearchIcon,
  WrenchIcon,
} from "lucide-react";

import { PierreEntryIcon } from "../../../components/chat/PierreEntryIcon";
import { ProviderInstanceIcon } from "../../../components/chat/ProviderInstanceIcon";
import { InlineButton } from "../../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../../components/ui/popover";
import { useRenderedAppearance } from "../../../hooks/useTheme";
import { cn } from "../../../lib/utils";
import { hasSpecificPierreIconForFileName } from "../../../pierre-icons";
import { useRightPanelStore } from "../../../rightPanelStore";
import type { ChatFileAttachment } from "../../../types";
import { SilanCompanionAvatar } from "../../silanAvatars";
import { SilanSpaceSeal } from "../../spaces/SilanSpaceSeal";
import {
  SilanNoteVisualGlyph,
  type SilanCitationEntity,
  type SilanEntityPauseState,
} from "../stream/SilanEntityChip";
import { SilanThoughtMarkdown } from "./SilanThoughtMarkdown";
import { classifySilanToolError } from "./silanTraceHumanize.logic";
import { PAGINATED_DOC_EXT_RE } from "./silanTraceToolMap.logic";
import type {
  SilanTraceItem,
  SilanTracePillTarget,
  SilanTraceVerbKind,
} from "./SilanTurnTrace.logic";
import { formatWorkRunnerName, resolveWorkProviderDriverKind } from "./WorkApproval.logic";

export function formatSilanTraceVerb(
  verb: SilanTraceVerbKind,
  gt: ReturnType<typeof useGT>,
): string {
  switch (verb) {
    case "checkingMemory":
      return gt("Checking memory");
    case "checkedMemory":
      return gt("Checked memory");
    case "savedMemory":
      return gt("Saved memory");
    case "savedRemembrance":
      return gt("Saved remembrance");
    case "revisedMemory":
      return gt("Revised memory");
    case "checkedUnderstanding":
      return gt("Checked understanding");
    case "recordedUnderstanding":
      return gt("Recorded understanding");
    case "revisedUnderstanding":
      return gt("Revised understanding");
    case "retractedUnderstanding":
      return gt("Retracted understanding");
    case "updatedRule":
      return gt("Updated working default");
    case "blockedInference":
      return gt("Blocked inference");
    case "unblockedInference":
      return gt("Unblocked inference");
    case "readingNote":
      return gt("Reading note");
    case "writingNote":
      return gt("Writing note");
    case "readNote":
      return gt("Read note");
    case "createdNote":
      return gt("Created note");
    case "updatedNote":
      return gt("Updated note");
    case "readingFile":
      return gt("Reading file");
    case "readFile":
      return gt("Read file", { $context: "silan turn trace verb" });
    case "searchingNotes":
      return gt("Searching notes");
    case "searchedNotes":
      return gt("Searched notes");
    case "searchingTopics":
      return gt("Searching topics");
    case "searchedTopics":
      return gt("Searched topics");
    case "searchingRecords":
      return gt("Searching records");
    case "searchedRecords":
      return gt("Searched records");
    case "draftingBot":
      return gt("Drafting bot");
    case "draftedBot":
      return gt("Drafted bot");
    case "dispatchingTask":
      return gt("Dispatching task");
    case "dispatchedTask":
      return gt("Dispatched check");
    case "checkedTask":
      return gt("Checked task");
    case "cancelledTask":
      return gt("Cancelled task");
    case "verifiedTask":
      return gt("Verified task");
    case "recordedJudgement":
      return gt("Recorded judgement");
    case "completedSubtask":
      return gt("Completed subtask");
    case "failedSubtask":
      return gt("Subtask failed");
    case "updatedSpace":
      return gt("Updated space");
    case "updatedMatter":
      return gt("Updated progress");
    case "renamedTopic":
      return gt("Renamed topic");
    case "callingTool":
      return gt("Calling tool");
    case "calledTool":
      return gt("Called tool");
    case "failedTool":
      return gt("Step didn't go through", { $context: "silan trace step verb" });
    case "skippedMemoryBySetting":
      return gt("Not saved to memory, per your settings", { $context: "silan trace step verb" });
  }
}

export function SilanTraceExpandedItem({
  item,
  hostRef,
  explicitEnvironmentId,
  conversationId,
  conversations,
  notes,
  anchoredWorks,
  hasWorkspaceProject,
  fileAttachments,
  openInlineKeys,
  onToggleInlineDrawer,
  getEntityPauseState,
  onOpenNotes,
  onOpenWorkInPanel,
  onOpenEntity,
  onPauseEntity,
  onSelectTopic,
}: {
  readonly item: SilanTraceItem;
  readonly hostRef: ScopedThreadRef;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId;
  readonly conversations?: ReadonlyArray<SilanConversation> | undefined;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork> | undefined;
  readonly hasWorkspaceProject: boolean;
  readonly fileAttachments?: ReadonlyArray<ChatFileAttachment> | undefined;
  readonly openInlineKeys: ReadonlySet<string>;
  readonly onToggleInlineDrawer: (drawerKey: string) => void;
  readonly getEntityPauseState?:
    | ((entity: SilanCitationEntity) => SilanEntityPauseState | undefined)
    | undefined;
  readonly onOpenNotes: (pageId?: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork) => void;
  readonly onOpenEntity: (entity: SilanCitationEntity) => void;
  readonly onPauseEntity?:
    | ((entity: SilanCitationEntity, action: "pause" | "resume") => void)
    | undefined;
  readonly onSelectTopic?: ((conversationId: SilanConversationId) => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const resolvedTheme = useRenderedAppearance();

  const findMatchingAttachment = (rawPath: string): ChatFileAttachment | undefined => {
    if (!fileAttachments || fileAttachments.length === 0) return undefined;
    const trimmed = rawPath.trim();
    const base = trimmed.split(/[\\/]/u).pop() ?? trimmed;
    return fileAttachments.find((att) => att.name === trimmed || att.name === base);
  };

  const renderPill = (pill: SilanTracePillTarget, itemKey: string) => {
    switch (pill.kind) {
      case "note": {
        const displayLabel = pill.label || `《${gt("Untitled note")}》`;
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="note"
            onClick={() =>
              onOpenNotes(
                pill.objectId,
                pill.label ? pill.label.replace(/^《|》$/gu, "") : undefined,
              )
            }
          >
            <SilanNoteVisualGlyph label={displayLabel} theme={resolvedTheme} className="size-3.5" />
            <span className="max-w-52 truncate">{displayLabel}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
          </button>
        );
      }
      case "memory":
      case "understanding": {
        const fallbackLabel =
          pill.label || (pill.kind === "memory" ? gt("Memory") : gt("Understanding"));
        const source = pill.source;
        if (!source) {
          return (
            <button
              type="button"
              data-silan-trace-pill=""
              data-pill-kind="memory"
              onClick={() =>
                void navigate({
                  to: "/her",
                  search: {
                    tab: "about",
                    ...(explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {}),
                  },
                })
              }
            >
              <BookOpenIcon aria-hidden="true" className="size-3 shrink-0" />
              <span className="max-w-52 truncate">{fallbackLabel}</span>
              <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
            </button>
          );
        }

        const originShortLabel = source.origin === "userStated" ? gt("You said") : gt("Inferred");
        const spaceScope = source.spaceScope;
        const headerTitle =
          spaceScope !== undefined
            ? `${spaceScope.kind === "global" ? gt("Global", { $context: "silan her space scope" }) : spaceScope.title} · ${originShortLabel}`
            : source.origin === "userStated"
              ? gt("What you said on {date}", {
                  date: source.dateLabel,
                  $context: "silan entity hover card header",
                })
              : gt("Inferred on {date}", {
                  date: source.dateLabel,
                  $context: "silan entity hover card header",
                });

        const citationEntity: SilanCitationEntity = {
          kind: "memory",
          key: `trace-mem:${source.memoryId}`,
          memoryId: source.memoryId,
          revision: source.revision,
          label: source.label,
          origin: source.origin,
          dateLabel: source.dateLabel,
          quote: source.quote,
          ...(source.fromTopicTitle ? { fromTopicTitle: source.fromTopicTitle } : {}),
          ...(spaceScope ? { spaceScope } : {}),
          canPause: source.canPause,
        };

        return (
          <Popover>
            <PopoverTrigger
              render={
                <button type="button" data-silan-trace-pill="" data-pill-kind="memory">
                  <BookOpenIcon aria-hidden="true" className="size-3 shrink-0" />
                  <span className="max-w-52 truncate">{fallbackLabel}</span>
                  <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                </button>
              }
            />
            <PopoverPopup
              side="top"
              align="start"
              sideOffset={6}
              padding="none"
              className="w-76 overflow-hidden"
            >
              <div className="flex min-h-8 items-center gap-1.5 border-b border-border/70 bg-silan-mist/65 px-3 py-1 text-xs font-medium text-foreground">
                {spaceScope?.kind === "space" ? (
                  <SilanSpaceSeal
                    space={{ id: spaceScope.spaceId, title: spaceScope.title }}
                    size="xs"
                  />
                ) : spaceScope?.kind === "global" ? (
                  <GlobeIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                ) : (
                  <BookOpenIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
                )}
                <span className="min-w-0 truncate">{headerTitle}</span>
                <span className="ms-auto shrink-0 text-xs">
                  <InlineButton tone="default" onClick={() => onOpenEntity(citationEntity)}>
                    <span>{gt("Open in Memory")}</span>
                    <ArrowUpRightIcon aria-hidden="true" className="size-3" />
                  </InlineButton>
                </span>
              </div>
              <div className="px-3 py-2.5 text-xs leading-4.5">
                <blockquote
                  data-silan-quote=""
                  className="ps-2.5 text-muted-foreground wrap-anywhere"
                >
                  {source.quote}
                </blockquote>
                {source.fromTopicTitle ||
                spaceScope !== undefined ||
                (source.canPause && onPauseEntity !== undefined) ? (
                  <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 truncate">
                      {source.fromTopicTitle
                        ? spaceScope !== undefined
                          ? `${gt("From “{topic}”", {
                              topic: source.fromTopicTitle,
                              $context: "silan entity hover card source topic",
                            })} · ${source.dateLabel}`
                          : gt("From “{topic}”", {
                              topic: source.fromTopicTitle,
                              $context: "silan entity hover card source topic",
                            })
                        : spaceScope !== undefined
                          ? source.dateLabel
                          : null}
                    </span>
                    {source.canPause && onPauseEntity
                      ? (() => {
                          const pauseState = getEntityPauseState?.(citationEntity);
                          const isPaused = pauseState?.paused ?? false;
                          const isPausePending = pauseState?.pending ?? false;
                          return (
                            <span className="inline-flex shrink-0 items-center gap-2 text-xs">
                              {isPaused ? <span>{gt("Paused")}</span> : null}
                              <InlineButton
                                tone="default"
                                disabled={isPausePending}
                                onClick={() =>
                                  onPauseEntity(citationEntity, isPaused ? "resume" : "pause")
                                }
                              >
                                {isPausePending
                                  ? isPaused
                                    ? gt("Resuming…")
                                    : gt("Pausing…")
                                  : isPaused
                                    ? gt("Resume", { $context: "silan memory resume" })
                                    : gt("Pause this")}
                              </InlineButton>
                            </span>
                          );
                        })()
                      : null}
                  </div>
                ) : null}
                {getEntityPauseState?.(citationEntity)?.failed ? (
                  <p role="alert" className="mt-1.5 text-2xs text-destructive">
                    {gt("Could not update. Try again.")}
                  </p>
                ) : null}
              </div>
            </PopoverPopup>
          </Popover>
        );
      }
      case "file": {
        const matchedAttachment = findMatchingAttachment(pill.path);
        const canOpenInFilePanel =
          matchedAttachment !== undefined || (hasWorkspaceProject && !pill.isMaterialAttachment);
        const inlineDrawerKey = `file-inline:${itemKey}`;
        const isOpen = openInlineKeys.has(inlineDrawerKey);
        const FallbackFileIcon = PAGINATED_DOC_EXT_RE.test(pill.path) ? FileTextIcon : FileCodeIcon;
        const hasColoredIcon = hasSpecificPierreIconForFileName(pill.path);
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="file"
            data-silan-mono=""
            aria-expanded={canOpenInFilePanel ? undefined : isOpen}
            onClick={() => {
              if (matchedAttachment) {
                useRightPanelStore
                  .getState()
                  .openAttachment(hostRef, matchedAttachment, pill.page ?? pill.line);
                return;
              }
              if (canOpenInFilePanel) {
                useRightPanelStore.getState().openFile(hostRef, pill.path, pill.line ?? pill.page);
                return;
              }
              onToggleInlineDrawer(inlineDrawerKey);
            }}
          >
            {hasColoredIcon ? (
              <PierreEntryIcon
                pathValue={pill.path}
                kind="file"
                theme={resolvedTheme}
                className="size-3.5 shrink-0"
              />
            ) : (
              <FallbackFileIcon aria-hidden="true" className="size-3 shrink-0" />
            )}
            <span className="max-w-72 truncate">{pill.label}</span>
            {canOpenInFilePanel ? (
              <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
            ) : (
              <ChevronDownIcon
                aria-hidden="true"
                className={cn(
                  "size-3 shrink-0 opacity-75 transition-transform duration-150",
                  isOpen && "rotate-180",
                )}
              />
            )}
          </button>
        );
      }
      case "bot": {
        const matchedWork = pill.workId
          ? anchoredWorks?.find((w) => w.id === pill.workId)
          : anchoredWorks?.[0];
        const botDriverKind = pill.runnerInstanceId
          ? resolveWorkProviderDriverKind(pill.runnerInstanceId)
          : null;
        const botRunnerName = pill.runnerInstanceId
          ? formatWorkRunnerName(pill.runnerInstanceId)
          : null;
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="bot"
            onClick={() => {
              if (matchedWork) {
                onOpenWorkInPanel(matchedWork);
                return;
              }
              if (pill.botId) {
                onOpenEntity({
                  kind: "bot",
                  key: `trace-bot:${pill.botId}`,
                  botId: pill.botId,
                  label: pill.label,
                  summary: pill.summary,
                  avatar: {
                    seed: pill.avatarSeed,
                    title: pill.label,
                    summary: pill.summary ?? pill.label,
                    runnerInstanceId: pill.runnerInstanceId,
                  },
                });
              }
            }}
          >
            <SilanCompanionAvatar
              avatar={{
                seed: pill.avatarSeed,
                title: pill.label,
                summary: pill.summary ?? pill.label,
                runnerInstanceId: pill.runnerInstanceId,
              }}
              state="idle"
              diameterPx={16}
            />
            <span className="max-w-56 truncate">{pill.label}</span>
            {botDriverKind && botRunnerName ? (
              <ProviderInstanceIcon
                driverKind={botDriverKind}
                displayName={botRunnerName}
                badgeContent="none"
                size="compact"
                iconClassName="size-3"
              />
            ) : null}
            <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
          </button>
        );
      }
      case "space": {
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="space"
            onClick={() => {
              if (pill.spaceId) {
                void navigate({
                  to: "/spaces/$spaceId",
                  params: { spaceId: pill.spaceId },
                  ...(explicitEnvironmentId
                    ? { search: { environmentId: explicitEnvironmentId } }
                    : {}),
                });
                return;
              }
              void navigate({
                to: "/her",
                search: {
                  tab: "matters",
                  ...(explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {}),
                },
              });
            }}
          >
            <SilanSpaceSeal space={{ id: pill.spaceId, title: pill.label }} size="2xs" />
            <span className="max-w-52 truncate">{pill.label}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
          </button>
        );
      }
      case "matter": {
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="matter"
            onClick={() =>
              void navigate({
                to: "/her",
                search: {
                  tab: "matters",
                  ...(explicitEnvironmentId ? { environmentId: explicitEnvironmentId } : {}),
                },
              })
            }
          >
            <FolderKanbanIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="max-w-52 truncate">{pill.label}</span>
            <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
          </button>
        );
      }
      case "inline": {
        const isOpen = openInlineKeys.has(pill.drawerKey);
        const displayLabel =
          pill.label ||
          (pill.detailKind === "notes"
            ? gt("{count, plural, one {# note} other {# notes}}", { count: notes.length })
            : pill.detailKind === "topics"
              ? gt("{count, plural, one {# topic} other {# topics}}", {
                  count: conversations?.length ?? 0,
                })
              : gt("Details"));
        const Icon =
          pill.detailKind === "notes" || pill.detailKind === "topics" ? SearchIcon : WrenchIcon;
        return (
          <button
            type="button"
            data-silan-trace-pill=""
            data-pill-kind="inline"
            aria-expanded={isOpen}
            onClick={() => onToggleInlineDrawer(pill.drawerKey)}
          >
            <Icon aria-hidden="true" className="size-3 shrink-0" />
            <span
              data-silan-mono={
                pill.detailKind === "tool" || pill.detailKind === "error" ? "" : undefined
              }
              className="max-w-52 truncate"
            >
              {displayLabel}
            </span>
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                "size-3 shrink-0 opacity-75 transition-transform duration-150",
                isOpen && "rotate-180",
              )}
            />
          </button>
        );
      }
    }
  };

  const describeToolError = (code: string | undefined) => {
    switch (classifySilanToolError(code)) {
      case "conflict":
        return gt("The content changed in the meantime, so this step was skipped.");
      case "notFound":
        return gt("What this step needed could not be found.");
      case "denied":
        return gt("This step needs your permission or confirmation first.");
      case "timeout":
        return gt("This step took too long and was stopped.");
      case "unavailable":
        return gt("What this step needs is not available right now.");
      case "limit":
        return gt("This step was skipped to avoid repeating work.");
      case "invalid":
        return gt("The request for this step was incomplete, so it was skipped.");
      case "generic":
        return gt("This step didn't finish. The reply continued without it.");
    }
  };

  const renderInlineDrawerContent = (stepItem: Extract<SilanTraceItem, { kind: "step" }>) => {
    const pill = stepItem.pill;
    if (!pill) return null;

    if (pill.kind === "file") {
      const matchedAttachment = findMatchingAttachment(pill.path);
      const canOpenInFilePanel =
        matchedAttachment !== undefined || (hasWorkspaceProject && !pill.isMaterialAttachment);
      const inlineDrawerKey = `file-inline:${stepItem.key}`;
      if (canOpenInFilePanel || !openInlineKeys.has(inlineDrawerKey)) return null;
      return (
        <div
          data-silan-card-inset=""
          className="ms-5 mt-1.5 flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground"
        >
          <span data-silan-mono="" className="min-w-0 truncate text-foreground">
            {pill.path}
          </span>
          {pill.byteRange ? (
            <span data-silan-mono="" className="shrink-0">
              {pill.byteRange.start}–{pill.byteRange.end} B
            </span>
          ) : (
            <span className="shrink-0">
              <T>Saved attachment</T>
            </span>
          )}
        </div>
      );
    }

    if (pill.kind !== "inline" || !openInlineKeys.has(pill.drawerKey)) {
      return null;
    }

    if (pill.detailKind === "notes") {
      const previewNotes = notes.slice(0, 4);
      return (
        <div data-silan-card-inset="" className="ms-5 mt-1.5 space-y-1 p-2 text-xs">
          {previewNotes.length > 0 ? (
            previewNotes.map((page) => (
              <button
                key={page.id}
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-start text-foreground hover:bg-silan-row"
                onClick={() => onOpenNotes(page.id, page.title.trim() || undefined)}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <SilanNoteVisualGlyph
                    label={page.title}
                    theme={resolvedTheme}
                    className="size-3.5"
                  />
                  <span className="min-w-0 truncate">
                    {page.title.trim() ? `《${page.title.trim()}》` : gt("Untitled note")}
                  </span>
                </span>
                <ArrowUpRightIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              </button>
            ))
          ) : (
            <p className="px-2 py-1 text-muted-foreground">
              <T>No matching notes in this space yet.</T>
            </p>
          )}
        </div>
      );
    }

    if (pill.detailKind === "topics") {
      const previewTopics = (conversations ?? [])
        .filter((itemTopic) => itemTopic.id !== conversationId)
        .slice(0, 4);
      return (
        <div data-silan-card-inset="" className="ms-5 mt-1.5 space-y-1 p-2 text-xs">
          {previewTopics.length > 0 ? (
            previewTopics.map((topic) => (
              <button
                key={topic.id}
                type="button"
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-start text-foreground hover:bg-silan-row"
                onClick={() => onSelectTopic?.(topic.id)}
              >
                <span className="min-w-0 truncate">{topic.title || gt("Untitled topic")}</span>
                <ArrowUpRightIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              </button>
            ))
          ) : (
            <p className="px-2 py-1 text-muted-foreground">
              <T>Searched recent topics.</T>
            </p>
          )}
        </div>
      );
    }

    return (
      <div
        data-silan-card-inset=""
        className="ms-5 mt-1.5 flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
      >
        {pill.detailKind === "error" ? (
          <span>{describeToolError(pill.errorText)}</span>
        ) : pill.toolName ? (
          <code data-silan-mono="" className="text-foreground">
            {pill.toolName}
          </code>
        ) : null}
      </div>
    );
  };

  switch (item.kind) {
    case "thought":
      return <SilanThoughtMarkdown text={item.text} />;
    case "hiddenReasoning":
      return (
        <p className="text-xs text-muted-foreground/80">
          <T>No visible reasoning was returned for this turn.</T>
        </p>
      );
    case "plan": {
      const statuses = {
        pending: { icon: CircleIcon, label: gt("Pending") },
        in_progress: { icon: CircleDotIcon, label: gt("In progress") },
        done: { icon: CheckIcon, label: gt("Done", { $context: "silan turn trace done" }) },
      };
      return (
        <ol aria-label={gt("Run plan")} className="space-y-1 text-xs text-muted-foreground/80">
          {item.steps.map(({ step, status }, index) => {
            const { icon: Icon, label } = statuses[status];
            return (
              // oxlint-disable-next-line react/no-array-index-key -- ordered checklist steps can repeat text
              <li key={index} className="flex items-center gap-1.5">
                <Icon
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 shrink-0",
                    status === "done" && "text-silan-ok",
                    status === "in_progress" && "text-primary",
                  )}
                />
                <span className="sr-only">{label} </span>
                <span
                  className={cn(status === "in_progress" && "font-medium text-muted-foreground")}
                >
                  {step}
                </span>
              </li>
            );
          })}
        </ol>
      );
    }
    case "recovery":
      return (
        <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground/80">
          <span className="font-medium text-muted-foreground">
            <T>Recovered after restart</T>
          </span>
          <span>
            <T>Committed</T>: {item.recovered.committed}
          </span>
          <span>
            <T>Retried</T>: {item.recovered.retried}
          </span>
          <span>
            <T>Needs checking</T>: {item.recovered.unknown}
          </span>
        </p>
      );
    case "budget":
      return (
        <p className="text-xs text-muted-foreground/80">
          <T>The response reached its generation limit.</T>
        </p>
      );
    case "step":
      return (
        <div>
          <div className="flex min-h-5.5 flex-wrap items-center gap-1.5 text-xs text-muted-foreground/80">
            {item.status === "running" ? (
              <span data-silan-spin-ring="" aria-hidden="true" className="size-3 shrink-0" />
            ) : item.status === "error" ? (
              <AlertCircleIcon aria-hidden="true" className="size-3.5 shrink-0 text-destructive" />
            ) : (
              <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-silan-ok" />
            )}
            <span className="font-medium text-muted-foreground">
              {formatSilanTraceVerb(item.verb, gt)}
            </span>
            {item.pill ? renderPill(item.pill, item.key) : null}
            {item.durationSeconds ? (
              <span data-silan-mono="" className="ms-auto text-2xs text-muted-foreground/80">
                {item.durationSeconds}s
              </span>
            ) : null}
          </div>
          {renderInlineDrawerContent(item)}
        </div>
      );
  }
}
