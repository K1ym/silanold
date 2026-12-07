import type {
  SilanNowDecisionAction,
  SilanNowJumpTarget,
  SilanNowRetryAction,
  SilanNowState,
} from "@t3tools/client-runtime/state/silan";
import { useGT } from "gt-react";

import { cn } from "../../../lib/utils";
import { SilanCompanionAvatar } from "../../silanAvatars";
import { NowCornerFlower, NowPaginationDots } from "../SilanNowParts";
import {
  decisionButtonLabel,
  formatErrorFact,
  formatWaitFact,
  formatWorkFact,
} from "./silanNowFormatters";

type WaitNowItem = Extract<SilanNowState, { readonly kind: "wait" }>["items"][number];
type ErrNowItem = Extract<SilanNowState, { readonly kind: "err" }>["items"][number];
type WorkNowItem = Extract<SilanNowState, { readonly kind: "work" }>["items"][number];
export type SilanNowStartStatus = "queued_to_start" | "started" | "blocked";

export function SilanNowWaitCard({
  item,
  itemCount,
  activeIndex,
  stackDepth,
  busy,
  failed,
  startStatus = null,
  primaryReady,
  secondaryReady,
  lookLabel,
  onSelectIndex,
  onExecuteDecision,
  onJump,
}: {
  readonly item: WaitNowItem;
  readonly itemCount: number;
  readonly activeIndex: number;
  readonly stackDepth: number;
  readonly busy: boolean;
  readonly failed: boolean;
  readonly startStatus?: SilanNowStartStatus | null;
  readonly primaryReady: boolean;
  readonly secondaryReady: boolean;
  readonly lookLabel: string;
  readonly onSelectIndex: (next: number) => void;
  readonly onExecuteDecision: (itemKey: string, action: SilanNowDecisionAction) => void;
  readonly onJump: (target: SilanNowJumpTarget) => void;
}) {
  const gt = useGT();
  const jumpAsPrimary = !primaryReady && !secondaryReady && item.jumpTarget !== null;
  const startStatusText =
    startStatus === "queued_to_start"
      ? gt("Approved · Queued to start", { $context: "silan now start receipt" })
      : startStatus === "started"
        ? gt("Approved · Started", { $context: "silan now start receipt" })
        : startStatus === "blocked"
          ? gt("Approved · Waiting for an available runner", {
              $context: "silan now start receipt",
            })
          : null;

  return (
    <section
      aria-label={gt("Now", { $context: "silan now region" })}
      data-silan-now="wait"
      data-silan-now-start-status={startStatus ?? undefined}
      data-stack-depth={stackDepth > 0 ? String(stackDepth) : undefined}
      className={cn("relative isolate", stackDepth === 1 && "pb-1.5", stackDepth === 2 && "pb-2.5")}
    >
      <div
        data-silan-now-card="cobalt"
        className="relative z-10 flex flex-col gap-1 overflow-hidden"
      >
        <div
          data-silan-now-sub="cobalt"
          className="flex items-center gap-1.5 text-2xs leading-3.75"
        >
          <span>{gt("Now · Needs approval", { $context: "silan now wait eyebrow" })}</span>
          {itemCount > 1 ? (
            <span data-silan-mono="" className="ms-auto tabular-nums">
              {`${activeIndex + 1}/${itemCount}`}
            </span>
          ) : null}
        </div>
        <div className="flex items-start gap-2 min-w-0">
          {item.avatar ? (
            <SilanCompanionAvatar
              avatar={item.avatar}
              state="wait"
              surface="cobalt"
              className="mt-0.5"
            />
          ) : null}
          <span data-silan-now-hl="" className="min-w-0 flex-1 wrap-anywhere">
            {item.title}
          </span>
        </div>
        <div data-silan-now-sub="cobalt" className="text-xs leading-4 wrap-anywhere">
          {item.actorName ? `${item.actorName} · ` : null}
          {formatWaitFact(item.fact, gt)}
        </div>
        {failed ? (
          <div role="alert" className="text-xs leading-4">
            {gt("Could not update this task. Try again.")}
          </div>
        ) : startStatusText ? (
          <div role="status" aria-live="polite" className="text-xs leading-4">
            {startStatusText}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
          {primaryReady && item.primaryAction ? (
            <button
              type="button"
              data-silan-now-btn="primary"
              disabled={busy}
              onClick={() => onExecuteDecision(item.key, item.primaryAction!)}
            >
              {decisionButtonLabel(item.primaryAction.labelKind, gt)}
            </button>
          ) : jumpAsPrimary && item.jumpTarget ? (
            <button
              type="button"
              data-silan-now-btn="primary"
              onClick={() => onJump(item.jumpTarget!)}
            >
              {lookLabel}
            </button>
          ) : null}
          {secondaryReady && item.secondaryAction ? (
            <button
              type="button"
              data-silan-now-btn="secondary"
              disabled={busy}
              onClick={() => onExecuteDecision(item.key, item.secondaryAction!)}
            >
              {decisionButtonLabel(item.secondaryAction.labelKind, gt)}
            </button>
          ) : null}
          {!jumpAsPrimary && item.jumpTarget ? (
            <button
              type="button"
              data-silan-now-btn="text"
              className="ms-1.5"
              onClick={() => onJump(item.jumpTarget!)}
            >
              {lookLabel}
            </button>
          ) : null}
        </div>
        <NowPaginationDots count={itemCount} activeIndex={activeIndex} onSelect={onSelectIndex} />
        <NowCornerFlower kind="wait" />
      </div>
      {stackDepth >= 1 ? <span aria-hidden="true" data-silan-now-layer="1" /> : null}
      {stackDepth >= 2 ? <span aria-hidden="true" data-silan-now-layer="2" /> : null}
    </section>
  );
}

export function SilanNowErrCard({
  item,
  itemCount,
  activeIndex,
  stackDepth,
  busy,
  failed,
  canStartWork,
  lookLabel,
  onSelectIndex,
  onExecuteRetry,
  onJump,
}: {
  readonly item: ErrNowItem;
  readonly itemCount: number;
  readonly activeIndex: number;
  readonly stackDepth: number;
  readonly busy: boolean;
  readonly failed: boolean;
  readonly canStartWork: boolean;
  readonly lookLabel: string;
  readonly onSelectIndex: (next: number) => void;
  readonly onExecuteRetry: (itemKey: string, retry: SilanNowRetryAction) => void;
  readonly onJump: (target: SilanNowJumpTarget) => void;
}) {
  const gt = useGT();
  const headline = item.actorName
    ? gt("{actor} could not finish: {task}", {
        actor: item.actorName,
        task: item.taskTitle,
        $context: "silan now error headline with actor",
      })
    : gt("Could not finish: {task}", {
        task: item.taskTitle,
        $context: "silan now error headline",
      });

  return (
    <section
      aria-label={gt("Now", { $context: "silan now region" })}
      data-silan-now="err"
      data-stack-depth={stackDepth > 0 ? String(stackDepth) : undefined}
      className={cn("relative isolate", stackDepth === 1 && "pb-1.5", stackDepth === 2 && "pb-2.5")}
    >
      <div
        data-silan-now-card="cobalt"
        className="relative z-10 flex flex-col gap-1 overflow-hidden"
      >
        <div
          data-silan-now-sub="cobalt"
          className="flex items-center gap-1.5 text-2xs leading-3.75"
        >
          <span>{gt("Now · Needs attention", { $context: "silan now err eyebrow" })}</span>
          {itemCount > 1 ? (
            <span data-silan-mono="" className="ms-auto tabular-nums">
              {`${activeIndex + 1}/${itemCount}`}
            </span>
          ) : null}
        </div>
        <div className="flex items-start gap-2 min-w-0">
          {item.avatar ? (
            <SilanCompanionAvatar
              avatar={item.avatar}
              state="err"
              surface="cobalt"
              className="mt-0.5"
            />
          ) : null}
          <span data-silan-now-hl="" className="min-w-0 flex-1 wrap-anywhere">
            {headline}
          </span>
        </div>
        <div data-silan-now-sub="cobalt" className="text-xs leading-4 wrap-anywhere">
          {formatErrorFact(item.fact, gt)}
        </div>
        {failed ? (
          <div role="alert" className="text-xs leading-4">
            {gt("Could not update this task. Try again.")}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
          {item.jumpTarget ? (
            <button
              type="button"
              data-silan-now-btn="primary"
              onClick={() => onJump(item.jumpTarget!)}
            >
              {lookLabel}
            </button>
          ) : null}
          {item.retryAction && canStartWork ? (
            <button
              type="button"
              data-silan-now-btn="secondary"
              disabled={busy}
              onClick={() => onExecuteRetry(item.key, item.retryAction!)}
            >
              {gt("Retry", { $context: "silan now retry action" })}
            </button>
          ) : null}
        </div>
        <NowPaginationDots count={itemCount} activeIndex={activeIndex} onSelect={onSelectIndex} />
        <NowCornerFlower kind="err" />
      </div>
      {stackDepth >= 1 ? <span aria-hidden="true" data-silan-now-layer="1" /> : null}
      {stackDepth >= 2 ? <span aria-hidden="true" data-silan-now-layer="2" /> : null}
    </section>
  );
}

export function SilanNowWorkCard({
  item,
  itemCount,
  activeIndex,
  stackDepth,
  startStatus = null,
  lookLabel,
  onSelectIndex,
  onJump,
}: {
  readonly item: WorkNowItem;
  readonly itemCount: number;
  readonly activeIndex: number;
  readonly stackDepth: number;
  readonly startStatus?: SilanNowStartStatus | null;
  readonly lookLabel: string;
  readonly onSelectIndex: (next: number) => void;
  readonly onJump: (target: SilanNowJumpTarget) => void;
}) {
  const gt = useGT();
  const effectiveStartStatus: SilanNowStartStatus =
    startStatus ?? (item.fact.kind === "queued" ? "queued_to_start" : "started");
  const workingHeadline = item.actorName
    ? gt("Waiting on {actor}: {task}", {
        actor: item.actorName,
        task: item.taskTitle,
        $context: "silan now working headline with actor",
      })
    : gt("Following {task}", {
        task: item.taskTitle,
        $context: "silan now working headline",
      });

  return (
    <section
      aria-label={gt("Now", { $context: "silan now region" })}
      data-silan-now="work"
      data-silan-now-start-status={effectiveStartStatus}
      data-stack-depth={stackDepth > 0 ? String(stackDepth) : undefined}
      className={cn("relative isolate", stackDepth === 1 && "pb-1.5", stackDepth === 2 && "pb-2.5")}
    >
      <div
        data-silan-now-card="cobalt"
        className="relative z-10 flex flex-col gap-1 overflow-hidden"
      >
        <div
          data-silan-now-sub="cobalt"
          className="flex items-center gap-1.5 text-2xs leading-3.75"
        >
          <span>
            {effectiveStartStatus === "queued_to_start"
              ? gt("Now · Queued to start", { $context: "silan now work queued eyebrow" })
              : gt("Now · In progress", { $context: "silan now work eyebrow" })}
          </span>
          {itemCount > 1 ? (
            <button
              type="button"
              data-silan-now-count=""
              aria-label={gt("Next item", { $context: "silan now pagination next" })}
              className="ms-auto shrink-0 cursor-pointer bg-transparent p-0 text-2xs leading-3.75 tabular-nums outline-none focus-visible:underline"
              onClick={() => onSelectIndex(activeIndex + 1)}
            >
              +{itemCount - 1}
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <SilanCompanionAvatar avatar={item.avatar} state="work" surface="cobalt" />
          <span data-silan-now-hl="" className="min-w-0 flex-1 truncate">
            {workingHeadline}
          </span>
        </div>
        <div data-silan-now-sub="cobalt" className="text-xs leading-4 truncate">
          {formatWorkFact(item.fact, gt)}
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          {item.jumpTarget ? (
            <button
              type="button"
              data-silan-now-btn="text"
              onClick={() => onJump(item.jumpTarget!)}
            >
              {lookLabel}
            </button>
          ) : (
            <span />
          )}
          <NowPaginationDots count={itemCount} activeIndex={activeIndex} onSelect={onSelectIndex} />
        </div>
        <NowCornerFlower kind="work" />
      </div>
      {stackDepth >= 1 ? <span aria-hidden="true" data-silan-now-layer="1" /> : null}
      {stackDepth >= 2 ? <span aria-hidden="true" data-silan-now-layer="2" /> : null}
    </section>
  );
}
