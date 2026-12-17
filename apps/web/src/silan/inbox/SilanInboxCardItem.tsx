// @effect-diagnostics globalDate:off -- Inbox relative day/time labels follow the user's device calendar.
import type { EnvironmentId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { SilanCredentialSummary } from "@t3tools/contracts/silan/credentials";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon, Code2Icon } from "lucide-react";

import { PierreEntryIcon } from "../../components/chat/PierreEntryIcon";
import { SilanWorkGitHandoffPanel } from "../../components/silan/SilanWorkGitHandoffPanel";
import { SilanChurnSpark, SilanPinnedCodeLens } from "../../components/silan/viz";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { formatDayAwareTimestamp, parseTimestampDate } from "../../timestampFormat";
import { SilanCredentialRequestCard } from "../chat/credentials/SilanCredentialRequestCard";
import {
  resolveSilanInboxCardShortcutButtons,
  type SilanInboxActionMutation,
  type SilanInboxCard,
  type SilanInboxSourceLink,
} from "./silanInbox.logic";
import type { SilanInboxVerifyDotState } from "./silanInbox.types";
import {
  isServerMcpWriteTitle,
  resolveSilanWorkApprovalReason,
  resolveSilanWorkDisplayTitle,
} from "../chat/thinking/silanWorkTitle.logic";
import { formatInboxActionButtonLabel, formatInboxKindLabel } from "./silanInboxLabels";

function formatInboxCardTimestamp(
  isoDate: string,
  timestampFormat: TimestampFormat,
  nowMs: number,
  gt: ReturnType<typeof useGT>,
): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return "";
  const nowDate = new Date(nowMs);
  const sameDay =
    date.getFullYear() === nowDate.getFullYear() &&
    date.getMonth() === nowDate.getMonth() &&
    date.getDate() === nowDate.getDate();
  if (sameDay) {
    const time = formatDayAwareTimestamp(isoDate, timestampFormat, nowMs);
    return nowMs - date.getTime() >= 15 * 60_000 ? gt("today at {time}", { time }) : time;
  }
  return formatDayAwareTimestamp(isoDate, timestampFormat, nowMs);
}

function resolveCardVerificationDots(
  card: SilanInboxCard,
): readonly [
  SilanInboxVerifyDotState,
  SilanInboxVerifyDotState,
  SilanInboxVerifyDotState,
  SilanInboxVerifyDotState,
] {
  if (card.verificationDots) return card.verificationDots;
  if (card.category === "credential") return ["pass", "pass", "pass", "warn"];
  if (card.category === "propose") return ["pass", "pass", "neutral", "pass"];
  if (card.urgent) return ["pass", "warn", "neutral", "warn"];
  return ["pass", "neutral", "neutral", "pass"];
}

function formatVerifyDotState(
  state: SilanInboxVerifyDotState,
  gt: ReturnType<typeof useGT>,
): string {
  switch (state) {
    case "pass":
      return gt("Passed", { $context: "silan inbox verify dot" });
    case "warn":
      return gt("Pending", { $context: "silan inbox verify dot" });
    case "fail":
      return gt("Failed", { $context: "silan inbox verify dot" });
    case "neutral":
      return gt("Not required", { $context: "silan inbox verify dot" });
  }
}

function InboxSourceLinkButton({
  sourceLink,
  theme,
  onOpenSourceLink,
}: {
  readonly sourceLink: SilanInboxSourceLink;
  readonly theme: "light" | "dark";
  readonly onOpenSourceLink: (sourceLink: SilanInboxSourceLink) => void;
}) {
  const gt = useGT();
  if (sourceLink.kind === "workDiff") {
    return (
      <button
        type="button"
        data-silan-inb-txt-btn=""
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span>{gt("View diff in panel")}</span>
      </button>
    );
  }
  if (sourceLink.kind === "note") {
    const notePathHint = sourceLink.title.includes(".")
      ? sourceLink.title
      : `${sourceLink.title.trim() || "note"}.md`;
    return (
      <button
        type="button"
        data-silan-inb-txt-btn={sourceLink.style === "compareNote" ? "muted" : ""}
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <PierreEntryIcon pathValue={notePathHint} kind="file" theme={theme} className="size-3.5" />
        <span>
          {sourceLink.style === "compareNote"
            ? gt("View comparison note")
            : gt("Open in Notes", { $context: "silan inbox" })}
        </span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
  }
  if (sourceLink.kind === "conversation") {
    const cleanTitle = sourceLink.title.trim();
    return (
      <button
        type="button"
        data-silan-inb-txt-btn="muted"
        data-silan-inbox-topic-link={sourceLink.conversationId}
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span className="max-w-72 truncate">
          {!cleanTitle
            ? gt("Open topic", { $context: "silan inbox" })
            : sourceLink.relation === "fromTopic"
              ? gt("From “{topic}”", { topic: cleanTitle })
              : gt("In “{topic}”", { topic: cleanTitle })}
        </span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
  }
  if (sourceLink.kind === "group") {
    return (
      <button
        type="button"
        data-silan-inb-txt-btn="muted"
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span className="max-w-72 truncate">
          {gt("In group “{group}”", { group: sourceLink.title })}
        </span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
  }
  if (sourceLink.kind === "bot") {
    return (
      <button
        type="button"
        data-silan-inb-txt-btn="muted"
        className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
        onClick={() => onOpenSourceLink(sourceLink)}
      >
        <span className="max-w-72 truncate">{gt("Open {bot}", { bot: sourceLink.title })}</span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      type="button"
      data-silan-inb-txt-btn="muted"
      className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
      onClick={() => onOpenSourceLink(sourceLink)}
    >
      <span className="max-w-72 truncate">{gt("In “{space}”", { space: sourceLink.title })}</span>
      <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
    </button>
  );
}

export function SilanInboxCardItem({
  environmentId,
  card,
  busy,
  isSelected,
  isPreviewOpen,
  returnNote,
  nowMs,
  timestampFormat,
  credentials,
  spacesById,
  onRegisterNode,
  onSelect,
  onTogglePreview,
  onChangeReturnNote,
  onOpenSourceLink,
  onOpenTopicById,
  onExecuteMutation,
  onWorkUpdated,
  batchSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: SilanInboxCard;
  readonly busy: boolean;
  readonly isSelected: boolean;
  readonly isPreviewOpen: boolean | undefined;
  readonly returnNote: string;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly onRegisterNode: (node: HTMLElement | null) => void;
  readonly onSelect: () => void;
  readonly onTogglePreview: () => void;
  readonly onChangeReturnNote: (next: string) => void;
  readonly onOpenSourceLink: (sourceLink: SilanInboxSourceLink) => void;
  readonly onOpenTopicById: (conversationId: SilanConversationId) => void;
  readonly onExecuteMutation: (
    cardKey: string,
    mutation: SilanInboxActionMutation,
    returnNote?: string,
  ) => void;
  readonly onWorkUpdated: (updated: SilanWork) => void;
  /** Present when this request can be allowed together with others from the same source. */
  readonly batchSelect?: { readonly checked: boolean; readonly onToggle: () => void } | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const appearance = useRenderedAppearance();
  // The server labels external tool writes in English; show the localized wording instead.
  const cardTitle =
    card.work && isServerMcpWriteTitle(card.work.title)
      ? resolveSilanWorkDisplayTitle(card.work, m)
      : card.title;
  const cardDescription = card.description
    ? resolveSilanWorkApprovalReason(card.description, m)
    : card.description;
  const cardShortcuts = resolveSilanInboxCardShortcutButtons(card);
  const gitHandoffWork =
    card.category === "accept" && card.work?.delegation?.result?.gitHandoff ? card.work : null;
  const hasHighRiskHandoff = Boolean(
    gitHandoffWork?.delegation?.result?.gitHandoff &&
    gitHandoffWork.delegation.result.gitHandoff.highRiskPaths.length > 0,
  );
  const defaultExpanded = Boolean(card.credentialRequest) || hasHighRiskHandoff;
  const effectivePreviewOpen = isPreviewOpen ?? defaultExpanded;

  const acceptAction = card.actions.find(
    (btn) => btn.mutation.kind === "workDecision" && btn.mutation.action === "accept",
  );
  const rejectAction = card.actions.find(
    (btn) => btn.mutation.kind === "workDecision" && btn.mutation.action === "reject",
  );

  const dots = resolveCardVerificationDots(card);
  const dotItems = [
    {
      id: "cleanWorktree",
      name: gt("Clean worktree", { $context: "silan inbox verify dot name" }),
      state: dots[0],
    },
    {
      id: "blindReview",
      name: gt("Blind review", { $context: "silan inbox verify dot name" }),
      state: dots[1],
    },
    {
      id: "gate",
      name: gt("Gate", { $context: "silan inbox verify dot name" }),
      state: dots[2],
    },
    {
      id: "baseline",
      name: gt("Baseline", { $context: "silan inbox verify dot name" }),
      state: dots[3],
    },
  ] as const;
  const verifySummaryLabel = dotItems
    .map((item) => `${item.name} ${formatVerifyDotState(item.state, gt)}`)
    .join(" · ");

  const actorLabel =
    card.actor.kind === "bot"
      ? card.actor.isDraftProposal
        ? gt("{name} (draft)", { name: card.actor.name })
        : card.actor.name
      : "Silan";

  const kindLabel = card.isFailedWork
    ? gt("Needs attention", { $context: "silan inbox failed kind" })
    : formatInboxKindLabel(card.category, gt);

  const latestBlindFinding =
    card.work?.delegation?.result?.verification?.blindReviewReceipts?.at(-1)
      ?.blockingFindings?.[0] ?? null;

  const showRowActions = !card.credentialRequest && !gitHandoffWork && card.actions.length > 0;
  const supportsReturnNote =
    cardShortcuts.reject !== null || card.actions.some((btn) => btn.mutation.kind === "workRetry");

  const previewChangedFiles = (() => {
    const handoff = card.work?.delegation?.result?.gitHandoff;
    if (handoff) {
      if ("changedFiles" in handoff && Array.isArray(handoff.changedFiles)) {
        return handoff.changedFiles.slice(0, 6);
      }
      if ("changedEntries" in handoff && Array.isArray(handoff.changedEntries)) {
        return handoff.changedEntries.slice(0, 6).map((e: { readonly path: string }) => e.path);
      }
    }
    if (card.work?.delegation?.result?.files.length) {
      return card.work.delegation.result.files.slice(0, 6).map((f) => f.path);
    }
    return [];
  })();

  const renderProposalSummary = () => {
    const meta = card.proposalMeta;
    if (!meta) return card.description;
    const roleClause =
      meta.role === "reviewer" || meta.access === "readOnly"
        ? gt("strictly read-only review, no file edits")
        : meta.role === "lead"
          ? gt("space lead")
          : gt("isolated worktree read & write");
    return (
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span>{gt("Default runner")}</span>
        <span className="inline-flex items-center gap-1 text-foreground">
          <Code2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span data-silan-mono="">
            {meta.runnerLabel} · {meta.model}
          </span>
        </span>
        {meta.targetSpaceTitle ? (
          <span>
            ·{" "}
            {gt("Suggested for space “{space}” ({role}).", {
              space: meta.targetSpaceTitle,
              role: roleClause,
            })}
          </span>
        ) : null}
      </span>
    );
  };

  return (
    <article
      ref={onRegisterNode}
      tabIndex={-1}
      data-silan-inb-card={card.urgent ? "urgent" : ""}
      data-silan-inb-category={card.category}
      data-selected={isSelected ? "" : undefined}
    >
      {/* Single-Axis Frameless Triage Row (0ms focus switch) */}
      <div
        data-silan-inb-row=""
        onClick={() => {
          onSelect();
        }}
      >
        {batchSelect ? (
          <span
            data-silan-inb-batch-check=""
            className="flex size-7 shrink-0 items-center justify-center"
            onClick={(event) => event.stopPropagation()}
          >
            <Checkbox
              checked={batchSelect.checked}
              onCheckedChange={() => batchSelect.onToggle()}
              aria-label={gt("Select “{title}” to allow together", { title: cardTitle })}
            />
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <div data-silan-inb-card-title="">
            {card.credentialRequest ? card.credentialRequest.label : cardTitle}
          </div>

          <div data-silan-inb-meta="">
            <span className={card.isFailedWork ? "text-silan-danger" : undefined}>{kindLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{actorLabel}</span>
            {card.space ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{card.space.title}</span>
              </>
            ) : null}
            {card.branchChip ? (
              <>
                <span aria-hidden="true">·</span>
                <span data-silan-mono="" className="text-foreground">
                  {card.branchChip}
                </span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            {card.headerRightMeta.kind === "testSummary" ? (
              <span data-silan-mono="" className="text-silan-ok-foreground">
                {card.headerRightMeta.diffSummary
                  ? gt("{passed}/{total} passed · {diff}", {
                      passed: card.headerRightMeta.passed,
                      total: card.headerRightMeta.total,
                      diff: card.headerRightMeta.diffSummary,
                    })
                  : gt("{passed}/{total} passed", {
                      passed: card.headerRightMeta.passed,
                      total: card.headerRightMeta.total,
                    })}
              </span>
            ) : (
              <span data-silan-mono="">
                {formatInboxCardTimestamp(card.headerRightMeta.iso, timestampFormat, nowMs, gt)}
              </span>
            )}

            {card.fileChips.map((filePath) => (
              <span key={filePath} className="inline-flex items-center gap-1 text-foreground/85">
                <span aria-hidden="true" className="text-muted-foreground">
                  ·
                </span>
                <PierreEntryIcon
                  pathValue={filePath}
                  kind="file"
                  theme={appearance}
                  className="size-3.5"
                />
                <span data-silan-mono="">{filePath}</span>
              </span>
            ))}

            {card.sourceLink ? (
              <span
                onClick={(event) => {
                  event.stopPropagation();
                }}
              >
                <InboxSourceLinkButton
                  sourceLink={card.sourceLink}
                  theme={appearance}
                  onOpenSourceLink={onOpenSourceLink}
                />
              </span>
            ) : null}
          </div>
        </div>

        {/* Right Metrics, 4 Verification Dots & Deep-Ink Primary CTA */}
        <div
          className="flex shrink-0 flex-wrap items-center gap-3 max-[600px]:w-full max-[600px]:justify-between"
          onClick={(event) => {
            event.stopPropagation();
          }}
        >
          {card.diffStats ? (
            <SilanChurnSpark
              additions={card.diffStats.insertions}
              deletions={card.diffStats.deletions}
              inboxBarAttr
              className="text-xs whitespace-nowrap"
            />
          ) : null}

          <Tooltip>
            <TooltipTrigger
              render={
                <span data-silan-inb-verify-dots="" aria-label={verifySummaryLabel}>
                  {dotItems.map((item) => (
                    <span key={item.id} data-silan-inb-vdot={item.state} />
                  ))}
                </span>
              }
            />
            <TooltipPopup>{verifySummaryLabel}</TooltipPopup>
          </Tooltip>

          <button
            type="button"
            data-silan-inb-preview-toggle=""
            aria-expanded={effectivePreviewOpen}
            aria-label={gt("Toggle preview")}
            onClick={() => {
              onSelect();
              onTogglePreview();
            }}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground"
          >
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 transition-transform duration-(--silan-dur-drawer,160ms)",
                effectivePreviewOpen && "rotate-180",
              )}
            />
          </button>

          {showRowActions ? (
            <div className="inline-flex items-center gap-1.5">
              {card.actions.map((actionBtn) => {
                const label = formatInboxActionButtonLabel(actionBtn, gt);
                const keycap = !isSelected
                  ? null
                  : cardShortcuts.primary?.id === actionBtn.id
                    ? "1"
                    : cardShortcuts.reject?.id === actionBtn.id
                      ? "2"
                      : null;

                if (actionBtn.tone === "mutedText") {
                  return (
                    <button
                      key={actionBtn.id}
                      type="button"
                      disabled={busy}
                      data-silan-inb-txt-btn="muted"
                      className="me-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                      onClick={() => onExecuteMutation(card.key, actionBtn.mutation, returnNote)}
                    >
                      <span>{label}</span>
                    </button>
                  );
                }

                if (actionBtn.tone === "primary") {
                  return (
                    <button
                      key={actionBtn.id}
                      type="button"
                      disabled={busy}
                      data-silan-ink-btn="sm"
                      className="gap-1.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      onClick={() => onExecuteMutation(card.key, actionBtn.mutation, returnNote)}
                    >
                      {keycap ? (
                        <span aria-hidden="true" data-silan-mono="" className="text-2xs opacity-70">
                          {keycap}
                        </span>
                      ) : null}
                      <span>{label}</span>
                    </button>
                  );
                }

                return (
                  <button
                    key={actionBtn.id}
                    type="button"
                    disabled={busy}
                    data-silan-inb-btn="secondary"
                    className="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                    onClick={() => onExecuteMutation(card.key, actionBtn.mutation, returnNote)}
                  >
                    {keycap ? (
                      <span aria-hidden="true" data-silan-mono="" className="text-2xs opacity-65">
                        {keycap}
                      </span>
                    ) : null}
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          ) : gitHandoffWork && !effectivePreviewOpen ? (
            <button
              type="button"
              data-silan-ink-btn="sm"
              onClick={() => {
                onSelect();
                onTogglePreview();
              }}
            >
              <T>Review & merge</T>
            </button>
          ) : null}
        </div>
      </div>

      {/* Pure CSS grid-template-rows: 0fr <-> 1fr Inline Mist Preview Drawer */}
      <div
        data-silan-inb-preview-drawer=""
        data-open={effectivePreviewOpen ? "true" : "false"}
        inert={!effectivePreviewOpen}
      >
        <div data-silan-inb-preview-inner="">
          <div data-silan-inb-preview-mist="">
            {card.credentialRequest ? (
              <SilanCredentialRequestCard
                environmentId={environmentId}
                request={card.credentialRequest}
                credentials={credentials}
                spacesById={spacesById}
                botName={card.actor.kind === "bot" ? card.actor.name : null}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2 text-xs text-muted-foreground">
                  <span>
                    {verifySummaryLabel}
                    {card.work
                      ? ` · ${gt("Budget {count} attempts", { count: card.work.budget })}`
                      : ""}
                  </span>
                  <div className="flex items-center gap-3">
                    {card.topicConversationId && card.sourceLink?.kind !== "conversation" ? (
                      <button
                        type="button"
                        data-silan-inb-txt-btn="muted"
                        onClick={() => onOpenTopicById(card.topicConversationId!)}
                      >
                        <span>{gt("Open original topic")}</span>
                        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
                      </button>
                    ) : null}
                    <span data-silan-mono="" className="text-2xs opacity-75">
                      <T context="silan inbox preview collapse hint">Space to collapse</T>
                    </span>
                  </div>
                </div>

                {card.proposalMeta ? (
                  <div className="text-xs leading-relaxed text-muted-foreground">
                    {renderProposalSummary()}
                  </div>
                ) : cardDescription ? (
                  <div className="text-xs leading-relaxed text-muted-foreground">
                    {cardDescription}
                  </div>
                ) : null}

                {latestBlindFinding ? (
                  <SilanPinnedCodeLens
                    filePath={
                      latestBlindFinding.file
                        ? latestBlindFinding.lineStart > 0
                          ? `${latestBlindFinding.file}:${latestBlindFinding.lineStart}`
                          : latestBlindFinding.file
                        : (previewChangedFiles[0] ?? card.title)
                    }
                    lines={
                      latestBlindFinding.lineStart > 0
                        ? [
                            {
                              newLine: latestBlindFinding.lineStart,
                              kind: "highlight",
                              text: latestBlindFinding.claim,
                            },
                          ]
                        : []
                    }
                    noteTitle={latestBlindFinding.claim}
                    noteBody={latestBlindFinding.evidence}
                  />
                ) : null}

                {previewChangedFiles.length > 0 && !gitHandoffWork ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>{gt("Files")}:</span>
                    {previewChangedFiles.map((filePath) => (
                      <span
                        key={filePath}
                        className="inline-flex items-center gap-1 text-foreground"
                      >
                        <PierreEntryIcon
                          pathValue={filePath}
                          kind="file"
                          theme={appearance}
                          className="size-3.5"
                        />
                        <span data-silan-mono="">{filePath}</span>
                      </span>
                    ))}
                  </div>
                ) : null}

                {gitHandoffWork ? (
                  <SilanWorkGitHandoffPanel
                    environmentId={environmentId}
                    work={gitHandoffWork}
                    compact
                    onWorkUpdated={onWorkUpdated}
                    canAcceptWithoutMerge={Boolean(acceptAction)}
                    onAcceptWithoutMerge={
                      acceptAction
                        ? () => onExecuteMutation(card.key, acceptAction.mutation, returnNote)
                        : undefined
                    }
                    canReturnForChanges={Boolean(rejectAction)}
                    onReturnForChanges={
                      rejectAction
                        ? () => onExecuteMutation(card.key, rejectAction.mutation, returnNote)
                        : undefined
                    }
                    externalBusy={busy}
                  />
                ) : null}

                {supportsReturnNote ? (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <Input
                      size="sm"
                      data-silan-inbox-return-note=""
                      value={returnNote}
                      aria-label={gt("Modification note")}
                      placeholder={gt("Optional note when returning or retrying…")}
                      onChange={(event) => onChangeReturnNote(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && returnNote.trim()) {
                          event.preventDefault();
                          const targetMutation =
                            cardShortcuts.reject?.mutation ??
                            card.actions.find((b) => b.mutation.kind === "workRetry")?.mutation;
                          if (targetMutation) {
                            onExecuteMutation(card.key, targetMutation, returnNote);
                          }
                        }
                      }}
                    />
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
