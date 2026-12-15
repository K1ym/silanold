import type {
  SilanNowDecisionAction,
  SilanNowJumpTarget,
  SilanNowRetryAction,
  SilanNowState,
} from "@t3tools/client-runtime/state/silan";
import { useGT } from "gt-react";

import { InlineButton } from "../../../components/ui/button";
import { cn } from "../../../lib/utils";
import { SilanCompanionAvatar } from "../../silanAvatars";
import { NowPaginationDots } from "../SilanNowParts";
import { decisionButtonLabel, formatErrorFact, formatWaitFact } from "./silanNowFormatters";

type WaitNowItem = Extract<SilanNowState, { readonly kind: "wait" }>["items"][number];
type ErrNowItem = Extract<SilanNowState, { readonly kind: "err" }>["items"][number];
export type SilanNowStartStatus = "queued_to_start" | "started" | "blocked";

const stripPrimaryBtnClass =
  "inline-flex h-6 cursor-pointer items-center justify-center rounded-md bg-foreground px-2.5 text-xs leading-none font-medium text-background transition-opacity outline-none hover:opacity-88 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-45";

const stripSecondaryBtnClass =
  "inline-flex h-6 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs leading-none font-medium text-foreground transition-colors outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-45";

export function SilanNowWaitCard({
  item,
  itemCount,
  activeIndex,
  surface,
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
  readonly surface: "sidebar" | "popover";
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
      className={cn("relative", surface === "sidebar" ? "mb-2" : "p-2.5")}
    >
      <div
        data-silan-now-card="strip"
        className="flex flex-col gap-1 rounded-lg border border-silan-ochre/35 bg-silan-ochre-surface/35 px-2.5 py-2"
      >
        <div className="flex items-center gap-1.5 text-2xs leading-3.75 text-muted-foreground">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
          <span className="font-medium text-silan-ochre-foreground">
            {gt("Now · Needs approval", { $context: "silan now wait eyebrow" })}
          </span>
          {itemCount > 1 ? (
            <span data-silan-mono="" className="ms-auto tabular-nums">
              {`${activeIndex + 1}/${itemCount}`}
            </span>
          ) : null}
        </div>
        <div className="flex min-w-0 items-start gap-2">
          {item.avatar ? (
            <SilanCompanionAvatar
              avatar={item.avatar}
              diameterPx={18}
              state="wait"
              className="mt-0.5"
            />
          ) : null}
          <span className="min-w-0 flex-1 text-xs leading-4.5 font-medium text-foreground wrap-anywhere">
            {item.title}
          </span>
        </div>
        <div className="text-2xs leading-3.75 text-muted-foreground wrap-anywhere">
          {item.actorName ? `${item.actorName} · ` : null}
          {formatWaitFact(item.fact, gt)}
        </div>
        {failed ? (
          <div role="alert" className="text-2xs leading-3.75 text-destructive">
            {gt("Could not update this task. Try again.")}
          </div>
        ) : startStatusText ? (
          <div role="status" aria-live="polite" className="text-2xs leading-3.75 text-foreground">
            {startStatusText}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {primaryReady && item.primaryAction ? (
            <button
              type="button"
              disabled={busy}
              className={stripPrimaryBtnClass}
              onClick={() => onExecuteDecision(item.key, item.primaryAction!)}
            >
              {decisionButtonLabel(item.primaryAction.labelKind, gt)}
            </button>
          ) : jumpAsPrimary && item.jumpTarget ? (
            <button
              type="button"
              className={stripPrimaryBtnClass}
              onClick={() => onJump(item.jumpTarget!)}
            >
              {lookLabel}
            </button>
          ) : null}
          {secondaryReady && item.secondaryAction ? (
            <button
              type="button"
              disabled={busy}
              className={stripSecondaryBtnClass}
              onClick={() => onExecuteDecision(item.key, item.secondaryAction!)}
            >
              {decisionButtonLabel(item.secondaryAction.labelKind, gt)}
            </button>
          ) : null}
          {!jumpAsPrimary && item.jumpTarget ? (
            <span className="ms-1 text-xs">
              <InlineButton tone="muted" onClick={() => onJump(item.jumpTarget!)}>
                {lookLabel}
              </InlineButton>
            </span>
          ) : null}
        </div>
        <NowPaginationDots count={itemCount} activeIndex={activeIndex} onSelect={onSelectIndex} />
      </div>
    </section>
  );
}

export function SilanNowErrCard({
  item,
  itemCount,
  activeIndex,
  surface,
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
  readonly surface: "sidebar" | "popover";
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
      className={cn("relative", surface === "sidebar" ? "mb-2" : "p-2.5")}
    >
      <div
        data-silan-now-card="strip"
        className="flex flex-col gap-1 rounded-lg border border-destructive/30 bg-background/85 px-2.5 py-2"
      >
        <div className="flex items-center gap-1.5 text-2xs leading-3.75 text-muted-foreground">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-destructive" />
          <span className="font-medium text-destructive">
            {gt("Now · Needs attention", { $context: "silan now err eyebrow" })}
          </span>
          {itemCount > 1 ? (
            <span data-silan-mono="" className="ms-auto tabular-nums">
              {`${activeIndex + 1}/${itemCount}`}
            </span>
          ) : null}
        </div>
        <div className="flex min-w-0 items-start gap-2">
          {item.avatar ? (
            <SilanCompanionAvatar
              avatar={item.avatar}
              diameterPx={18}
              state="err"
              className="mt-0.5"
            />
          ) : null}
          <span className="min-w-0 flex-1 text-xs leading-4.5 font-medium text-foreground wrap-anywhere">
            {headline}
          </span>
        </div>
        <div className="text-2xs leading-3.75 text-muted-foreground wrap-anywhere">
          {formatErrorFact(item.fact, gt)}
        </div>
        {failed ? (
          <div role="alert" className="text-2xs leading-3.75 text-destructive">
            {gt("Could not update this task. Try again.")}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {item.jumpTarget ? (
            <button
              type="button"
              className={stripPrimaryBtnClass}
              onClick={() => onJump(item.jumpTarget!)}
            >
              {lookLabel}
            </button>
          ) : null}
          {item.retryAction && canStartWork ? (
            <button
              type="button"
              disabled={busy}
              className={stripSecondaryBtnClass}
              onClick={() => onExecuteRetry(item.key, item.retryAction!)}
            >
              {gt("Retry", { $context: "silan now retry action" })}
            </button>
          ) : null}
        </div>
        <NowPaginationDots count={itemCount} activeIndex={activeIndex} onSelect={onSelectIndex} />
      </div>
    </section>
  );
}
