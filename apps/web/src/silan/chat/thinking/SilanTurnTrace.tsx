import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { SilanBotId, SilanBotRunner } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Atom } from "effect/reactivity";
import { useGT, useLocale } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { cn } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { silan } from "../../../state/silan";
import type { ChatFileAttachment } from "../../../types";
import type { SilanCitationEntity, SilanEntityPauseState } from "../stream/SilanEntityChip";
import { formatSilanTraceVerb, SilanTraceExpandedItem } from "./SilanTraceExpandedItem";
import { isSilanThoughtHeadingReadable } from "./silanTraceHumanize.logic";
import {
  projectSilanTurnTrace,
  type SilanLiveToolInput,
  type SilanReasoningSegmentInput,
  type SilanTraceSummaryMetrics,
} from "./SilanTurnTrace.logic";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
// Mirrors assets/silan/symbol/silan-quarter.svg (viewBox -1 -1 1 1); spins about its corner while live.
const SILAN_QUARTER_MARK_PATH =
  "M-0.4261 -0.5864C-0.4315 -0.6224 -0.4329 -0.6576 -0.4295 -0.6913C-0.4235 -0.7518 -0.4017 -0.8073 -0.3641 -0.8536C-0.3265 -0.8998 -0.2732 -0.9369 -0.2098 -0.9619C-0.1688 -0.9782 -0.1236 -0.9893 -0.0769 -0.9952C-0.0554 -0.9794 -0.0288 -0.97 0 -0.97L0 -0.2C-0.1105 -0.2 -0.2 -0.1105 -0.2 0L-0.9623 0C-0.9717 -0.0305 -0.9776 -0.0634 -0.9797 -0.0977C-0.9824 -0.1418 -0.9791 -0.1882 -0.9703 -0.2344C-0.9375 -0.258 -0.9162 -0.2964 -0.9162 -0.3399C-0.9162 -0.3542 -0.9185 -0.3679 -0.9227 -0.3807C-0.9027 -0.4233 -0.8781 -0.4628 -0.85 -0.4968C-0.8066 -0.5493 -0.7549 -0.5886 -0.6993 -0.61C-0.6436 -0.6315 -0.5842 -0.6351 -0.5248 -0.6222C-0.4917 -0.615 -0.4586 -0.6027 -0.4261 -0.5864Z";
const noCapabilityAtom = Atom.make(false);

export function SilanTurnTrace({
  hostRef,
  explicitEnvironmentId,
  run,
  hasVisibleText,
  bufferDraining,
  hideBudgetOutcome,
  conversationId,
  conversations,
  messageCreatedAt,
  nextMessageCreatedAt,
  combinedText,
  notes,
  memories,
  bots,
  anchoredWorks,
  conversationTitles,
  spacesById,
  fileAttachments,
  canPauseMemory,
  retainedPausedEntityKeys,
  getEntityPauseState,
  onOpenNotes,
  onOpenWorkInPanel,
  onOpenEntity,
  onPauseEntity,
  onSelectTopic,
  reasoningText,
  liveReasoningRound,
  reasoningSegments,
  thinkingDurationMs,
  liveTools,
  forceSettled,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly run: SilanRunSummary;
  readonly hasVisibleText: boolean;
  readonly bufferDraining: boolean;
  readonly hideBudgetOutcome?: boolean | undefined;
  readonly conversationId: SilanConversationId;
  readonly conversations?: ReadonlyArray<SilanConversation> | undefined;
  readonly messageCreatedAt: string;
  readonly nextMessageCreatedAt?: string | undefined;
  readonly combinedText: string;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly bots: ReadonlyArray<{
    readonly id: SilanBotId;
    readonly name: string;
    readonly summary: string;
    readonly avatar: { readonly seed: string };
    readonly defaultRunner: SilanBotRunner;
  }>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork> | undefined;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById?: ReadonlyMap<string, { readonly title: string }> | undefined;
  readonly fileAttachments?: ReadonlyArray<ChatFileAttachment> | undefined;
  readonly canPauseMemory: boolean;
  readonly retainedPausedEntityKeys?: ReadonlySet<string> | undefined;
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
  readonly reasoningText?: string | undefined;
  readonly liveReasoningRound?: number | undefined;
  readonly reasoningSegments?: ReadonlyArray<SilanReasoningSegmentInput> | undefined;
  readonly thinkingDurationMs?: number | undefined;
  readonly liveTools?: ReadonlyArray<SilanLiveToolInput> | undefined;
  readonly forceSettled?: boolean | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const spacesSupported = useAtomValue(
    typeof silan.spacesCapability === "function"
      ? silan.spacesCapability(hostRef.environmentId)
      : noCapabilityAtom,
  );
  const mountableProjectsQuery = useEnvironmentQuery(
    spacesSupported && typeof silan.mountableProjectsAtom === "function"
      ? silan.mountableProjectsAtom(hostRef.environmentId, null)
      : null,
  );
  const hasWorkspaceProject = (mountableProjectsQuery.data?.projects.length ?? 0) > 0;

  const effectiveRun = forceSettled ? { ...run, status: "completed" as const } : run;
  const trace = projectSilanTurnTrace({
    run: effectiveRun,
    hasVisibleText: forceSettled ? true : hasVisibleText,
    bufferDraining: forceSettled ? false : bufferDraining,
    ...(hideBudgetOutcome ? { hideBudgetOutcome: true } : {}),
    conversationId,
    messageCreatedAt,
    ...(nextMessageCreatedAt === undefined ? {} : { nextMessageCreatedAt }),
    combinedText,
    notes,
    memories,
    bots,
    ...(anchoredWorks === undefined ? {} : { anchoredWorks }),
    conversationTitles,
    ...(spacesById === undefined ? {} : { spacesById }),
    canPauseMemory,
    retainedPausedEntityKeys,
    ...(reasoningText === undefined ? {} : { reasoningText }),
    ...(liveReasoningRound === undefined ? {} : { liveReasoningRound }),
    ...(reasoningSegments === undefined ? {} : { reasoningSegments }),
    ...(thinkingDurationMs === undefined ? {} : { thinkingDurationMs }),
    ...(liveTools === undefined ? {} : { liveTools }),
  });

  // Always default collapsed while thinking or settled; user clicks to expand.
  const [expanded, setExpanded] = useState(false);
  const [openInlineKeys, setOpenInlineKeys] = useState<ReadonlySet<string>>(() => new Set());

  const [wasLive, setWasLive] = useState(() => trace.stage !== "settled");
  if (trace.stage !== "settled" && !wasLive) {
    setWasLive(true);
  }

  const [greetingFadeStep, setGreetingFadeStep] = useState<"idle" | "fading" | "hidden">("idle");
  if (!trace.isPureGreeting && greetingFadeStep !== "idle") {
    setGreetingFadeStep("idle");
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds pure casual reply trace bar for 250ms after settling, then fades out cleanly
  useEffect(() => {
    if (!trace.isPureGreeting || !wasLive) {
      return;
    }
    if (reducedMotion) {
      const hideId = window.setTimeout(() => setGreetingFadeStep("hidden"), 250);
      return () => window.clearTimeout(hideId);
    }
    const fadeId = window.setTimeout(() => setGreetingFadeStep("fading"), 250);
    const hideId = window.setTimeout(() => setGreetingFadeStep("hidden"), 430);
    return () => {
      window.clearTimeout(fadeId);
      window.clearTimeout(hideId);
    };
  }, [reducedMotion, trace.isPureGreeting, wasLive]);

  const greetingFadePhase: "visible" | "fading" | "hidden" = !trace.isPureGreeting
    ? "visible"
    : !wasLive
      ? "hidden"
      : greetingFadeStep === "idle"
        ? "visible"
        : greetingFadeStep;

  if (greetingFadePhase === "hidden") {
    return null;
  }

  const toggleInlineDrawer = (drawerKey: string) => {
    setOpenInlineKeys((prev) => {
      const next = new Set(prev);
      if (next.has(drawerKey)) next.delete(drawerKey);
      else next.add(drawerKey);
      return next;
    });
  };

  const buildToolSummaryClauses = (metrics: SilanTraceSummaryMetrics): string[] => {
    const clauses: string[] = [];
    if (metrics.readCount > 0) {
      clauses.push(
        gt("{count, plural, one {Read # source} other {Read # sources}}", {
          count: metrics.readCount,
        }),
      );
    }
    if (metrics.searchCount > 0) {
      clauses.push(
        gt("{count, plural, one {Searched # time} other {Searched # times}}", {
          count: metrics.searchCount,
        }),
      );
    }
    if (metrics.wroteNote) {
      clauses.push(gt("Updated note"));
    }
    if (metrics.savedMemory) {
      clauses.push(gt("Saved memory"));
    }
    if (metrics.updatedUnderstanding) {
      clauses.push(gt("Updated understanding"));
    }
    if (metrics.updatedSpace) {
      clauses.push(gt("Updated space"));
    } else if (metrics.updatedMatter) {
      clauses.push(gt("Updated progress"));
    }
    if (metrics.draftedBotName) {
      clauses.push(gt("Drafted bot"));
    }
    if (metrics.dispatchedTask) {
      clauses.push(gt("Dispatched check"));
    }
    if (metrics.failedToolCount > 0) {
      // Never surface raw error counts; the expanded trace explains each step.
      clauses.push(gt("Some steps didn't go through", { $context: "silan trace summary" }));
    } else if (clauses.length === 0 && metrics.otherToolCount > 0) {
      clauses.push(
        gt("{count, plural, one {Used # tool} other {Used # tools}}", {
          count: metrics.otherToolCount,
        }),
      );
    }
    return clauses.slice(0, 3);
  };

  const summaryText = (() => {
    if (trace.stage === "thinking") {
      if (trace.preSpeechHint) {
        if (trace.preSpeechHint.kind === "thoughtHeading") {
          return isSilanThoughtHeadingReadable(trace.preSpeechHint.text, locale)
            ? trace.preSpeechHint.text
            : gt("Thinking…");
        }
        if (trace.preSpeechHint.kind === "step") {
          return `${trace.preSpeechHint.text}…`;
        }
        const verbLabel = formatSilanTraceVerb(trace.preSpeechHint.verb, gt);
        return trace.preSpeechHint.target
          ? `${verbLabel} ${trace.preSpeechHint.target}…`
          : `${verbLabel}…`;
      }
      return gt("Thinking…");
    }

    const toolClauses = buildToolSummaryClauses(trace.metrics);

    if (trace.stage === "streaming") {
      const lead = gt("Replying");
      return toolClauses.length > 0 ? `${lead} · ${toolClauses.slice(0, 2).join(" · ")}` : lead;
    }

    const settledClauses: string[] = [];
    if (trace.hasThinking && trace.thinkingSeconds) {
      settledClauses.push(gt("Thought for {seconds}s", { seconds: trace.thinkingSeconds }));
    }
    settledClauses.push(...toolClauses);
    if (!trace.hasThinking && trace.totalSeconds && toolClauses.length > 0) {
      settledClauses.push(`${trace.totalSeconds}s`);
    }
    if (settledClauses.length === 0) {
      return trace.hasThinking
        ? gt("Thought briefly")
        : gt("Done", { $context: "silan status label" });
    }
    return settledClauses.join(" · ");
  })();

  const liveMark =
    trace.stage === "settled" ? null : (
      <svg
        aria-hidden="true"
        data-silan-trace-mark=""
        data-stage={trace.stage}
        viewBox="-1.1 -1.1 2.2 2.2"
        className="size-3.5 shrink-0"
      >
        <path
          d={SILAN_QUARTER_MARK_PATH}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    );

  const triggerInner = (
    <>
      {liveMark}
      <span className="min-w-0 truncate">{summaryText}</span>
      {trace.canExpand ? (
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 ease-out rtl:rotate-180",
            expanded && "rotate-90 rtl:rotate-90",
          )}
        />
      ) : null}
    </>
  );

  return (
    <div
      data-silan-turn-trace=""
      data-stage={trace.stage}
      className={cn(
        "flex flex-col transition-opacity duration-180 ease-out",
        greetingFadePhase === "fading" && "opacity-0",
      )}
    >
      {trace.canExpand ? (
        <button
          type="button"
          data-silan-trace-trigger=""
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {triggerInner}
        </button>
      ) : (
        <div data-silan-trace-trigger="" role="status">
          {triggerInner}
        </div>
      )}

      {trace.canExpand ? (
        <div
          data-silan-trace-drawer=""
          data-open={expanded ? "" : undefined}
          aria-hidden={!expanded}
          inert={!expanded}
          className={cn(!expanded && "pointer-events-none")}
        >
          <div className="min-h-0 overflow-hidden">
            <div
              data-silan-trace-rail=""
              className="flex max-h-64 flex-col gap-1.5 overflow-y-auto overscroll-contain pe-1"
            >
              {trace.items.map((item) => (
                <SilanTraceExpandedItem
                  key={item.key}
                  item={item}
                  hostRef={hostRef}
                  explicitEnvironmentId={explicitEnvironmentId}
                  conversationId={conversationId}
                  conversations={conversations}
                  notes={notes}
                  anchoredWorks={anchoredWorks}
                  hasWorkspaceProject={hasWorkspaceProject}
                  fileAttachments={fileAttachments}
                  openInlineKeys={openInlineKeys}
                  onToggleInlineDrawer={toggleInlineDrawer}
                  getEntityPauseState={getEntityPauseState}
                  onOpenNotes={onOpenNotes}
                  onOpenWorkInPanel={onOpenWorkInPanel}
                  onOpenEntity={onOpenEntity}
                  onPauseEntity={onPauseEntity}
                  onSelectTopic={onSelectTopic}
                />
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
