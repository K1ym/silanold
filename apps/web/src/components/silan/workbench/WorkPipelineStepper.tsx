import { T, useGT } from "gt-react";
import { CheckIcon, RefreshCwIcon, XIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { shortGitSha } from "../SilanWorkGitHandoffPanel.logic";
import type { WorkPipelineStepDescriptor, WorkPipelineStepId } from "./workbench.logic";

function renderStepLabel(id: WorkPipelineStepId, gt: ReturnType<typeof useGT>): string {
  switch (id) {
    case "workspace":
      return gt("Workspace", { $context: "silan work pipeline step" });
    case "commit":
      return gt("Commit", { $context: "silan work pipeline step" });
    case "baseline":
      return gt("Baseline", { $context: "silan work pipeline step" });
    case "blindReview":
      return gt("Blind review", { $context: "silan work pipeline step" });
    case "gate":
      return gt("Gate", { $context: "silan work pipeline step" });
    case "merge":
      return gt("Merge", { $context: "silan work pipeline step" });
  }
}

function renderStepSublabel(sublabel: string, gt: ReturnType<typeof useGT>): string {
  switch (sublabel) {
    case "ready":
      return gt("Ready", { $context: "silan work pipeline sublabel" });
    case "pending":
      return gt("Pending", { $context: "silan work pipeline sublabel" });
    case "running":
      return gt("Running", { $context: "silan work pipeline sublabel" });
    case "preparing":
      return gt("Preparing", { $context: "silan work pipeline sublabel" });
    case "failed":
      return gt("Failed", { $context: "silan work pipeline sublabel" });
    case "rebase":
      return gt("Behind", { $context: "silan work pipeline sublabel" });
    case "converged":
      return gt("Converged", { $context: "silan work pipeline sublabel" });
    case "decide":
      return gt("Decide", { $context: "silan work pipeline sublabel" });
    case "stale":
      return gt("Stale", { $context: "silan work pipeline sublabel" });
    case "optional":
      return gt("Ready", { $context: "silan work pipeline sublabel" });
    case "passed":
      return gt("Passed", { $context: "silan work pipeline sublabel" });
    case "merged":
      return gt("Merged", { $context: "silan work pipeline sublabel" });
    case "locked":
      return gt("Locked", { $context: "silan work pipeline sublabel" });
    default:
      return sublabel;
  }
}

export function WorkPipelineStepper({
  steps,
  behindTarget,
  targetBranch,
  targetHeadCommit,
  staleGateCommit,
  canRebase,
  rebasing,
  busy,
  onSelectStep,
  onRebase,
}: {
  readonly steps: ReadonlyArray<WorkPipelineStepDescriptor>;
  readonly behindTarget: boolean;
  readonly targetBranch: string;
  readonly targetHeadCommit?: string | undefined;
  readonly staleGateCommit?: string | null | undefined;
  readonly canRebase: boolean;
  readonly rebasing: boolean;
  readonly busy: boolean;
  readonly onSelectStep: (step: WorkPipelineStepDescriptor) => void;
  readonly onRebase: () => void;
}) {
  const gt = useGT();

  return (
    <div className="mt-5 flex flex-col gap-3">
      <div
        data-testid="silan-work-pipeline-stepper"
        aria-label={gt("Delivery pipeline")}
        className="relative py-0.5"
      >
        <div className="relative grid grid-cols-6">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-[9px] right-[calc(100%/12)] left-[calc(100%/12)] z-0 h-px bg-border"
          />
          {steps.map((step) => (
            <button
              key={step.id}
              type="button"
              data-pipeline-step={step.id}
              data-pipeline-state={step.state}
              onClick={() => onSelectStep(step)}
              className="group relative z-10 flex min-w-0 cursor-pointer flex-col items-center gap-1.5 px-0.5 text-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span
                className={cn(
                  "inline-flex size-[18px] items-center justify-center rounded-full transition-transform duration-(--silan-dur-press,120ms) ease-(--silan-ease-out) group-hover:scale-105 group-active:scale-95 motion-reduce:transition-none",
                  step.state === "done" && "bg-foreground text-background",
                  step.state === "error" &&
                    "border-2 border-silan-danger bg-background text-destructive-foreground ring-2 ring-background",
                  step.state === "warn" &&
                    "border border-silan-ochre bg-background ring-2 ring-background",
                  step.state === "ready" &&
                    "border-2 border-foreground bg-background ring-2 ring-background",
                  step.state === "todo" &&
                    "border border-border bg-background ring-2 ring-background",
                )}
              >
                {step.state === "done" ? (
                  <CheckIcon aria-hidden="true" className="size-2.5" strokeWidth={2} />
                ) : step.state === "error" ? (
                  <XIcon aria-hidden="true" className="size-2.5" strokeWidth={2} />
                ) : step.state === "warn" ? (
                  <span aria-hidden="true" className="size-[5px] rounded-full bg-silan-ochre" />
                ) : step.state === "ready" ? (
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-foreground" />
                ) : null}
              </span>
              <span
                className={cn(
                  "text-xs leading-tight whitespace-nowrap tabular-nums",
                  step.emphasis ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {renderStepLabel(step.id, gt)}
              </span>
              <span
                data-silan-mono=""
                className={cn(
                  "max-w-full truncate text-3xs leading-tight whitespace-nowrap tabular-nums",
                  step.tone === "error"
                    ? "text-destructive-foreground"
                    : step.tone === "warn"
                      ? "text-silan-ochre-foreground"
                      : "text-muted-foreground/80",
                )}
              >
                {renderStepSublabel(step.sublabel, gt)}
              </span>
            </button>
          ))}
        </div>
      </div>

      {behindTarget ? (
        <div
          data-testid="silan-behind-target-banner"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border/75 bg-silan-mist px-3.5 py-2.5 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
            <span className="text-foreground">
              <T>Baseline is behind the target branch. Rebase before merging.</T>
            </span>
            {targetHeadCommit ? (
              <span data-silan-mono="" className="text-muted-foreground tabular-nums">
                {targetBranch}@{shortGitSha(targetHeadCommit)}
              </span>
            ) : null}
          </div>
          {canRebase ? (
            <Button type="button" size="xs" variant="secondary" disabled={busy} onClick={onRebase}>
              <RefreshCwIcon aria-hidden="true" className="size-3" />
              <span>{rebasing ? gt("Rebasing…") : gt("Sync main into branch")}</span>
            </Button>
          ) : null}
        </div>
      ) : staleGateCommit ? (
        <div
          data-testid="silan-stale-receipt-banner"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-silan-mist px-3.5 py-2 text-xs text-muted-foreground"
        >
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-silan-ochre" />
          <span>
            {gt(
              "Branch HEAD moved past receipt {sha}. Re-run the gate on the latest commit before merging.",
              { sha: shortGitSha(staleGateCommit) },
            )}
          </span>
        </div>
      ) : null}
    </div>
  );
}
