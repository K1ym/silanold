import type { SilanWork, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { T, useGT } from "gt-react";
import { CheckIcon, CircleIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { SILAN_USER_BUBBLE_CLASS } from "../../../silan/chat/stream/SilanUserBubble";
import {
  extractWorkFileBasename,
  splitWorkStepCommand,
} from "../../../silan/chat/thinking/WorkApproval.logic";
import ChatMarkdown from "../../ChatMarkdown";
import { deriveWorkTraceTelemetry, formatCompactTokens } from "./workTelemetry.logic";

const RULER_TONE_CLASSES = [
  "bg-foreground",
  "bg-foreground/72",
  "bg-muted-foreground/70",
  "bg-muted-foreground/35",
] as const;

function renderSegmentLabel(
  id: "cached" | "freshInput" | "output" | "setup" | "thinking" | "files" | "commands",
  valueLabel: string,
  gt: ReturnType<typeof useGT>,
): string {
  switch (id) {
    case "cached":
      return gt("Prefix cache {val}", { val: valueLabel });
    case "freshInput":
      return gt("Fresh input {val}", { val: valueLabel });
    case "output":
      return gt("Output {val}", { val: valueLabel });
    case "setup":
      return gt("Workspace setup", { $context: "silan work trace legend" });
    case "thinking":
      return gt("Reasoning · {val}", { val: valueLabel });
    case "files":
      return gt("Code edits · {val}", { val: valueLabel });
    case "commands":
      return gt("Verification · {val}", { val: valueLabel });
  }
}

export function WorkTraceSection({
  work,
  progress,
  running,
  nowMs,
  workspaceRoot,
  onJumpToDiff,
}: {
  readonly work: SilanWork | null;
  readonly progress: SilanWorkProgress | undefined;
  readonly running: boolean;
  readonly nowMs: number;
  readonly workspaceRoot?: string | undefined;
  readonly onJumpToDiff: (filePath: string) => void;
}) {
  const gt = useGT();
  const telemetry = deriveWorkTraceTelemetry({ work, progress, nowMs });
  const delegation = work?.delegation;
  const setupStatus = progress?.setupStatus;
  const activeActivity = progress?.activeActivity;
  const recentActivities = progress?.recentActivities ?? [];
  const finalMessage = delegation?.result?.finalMessage?.trim() ?? "";

  const activeElapsedLabel = (() => {
    if (!activeActivity) return null;
    const started = Date.parse(activeActivity.startedAt);
    return Number.isFinite(started) ? formatDuration(Math.max(0, nowMs - started)) : null;
  })();

  return (
    <div data-testid="silan-work-trace-section" className="flex flex-col px-6 py-5">
      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <div className="text-xs whitespace-nowrap text-muted-foreground">
            <T>Elapsed</T>
          </div>
          <div className="mt-1 text-2xl leading-tight font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums">
            {telemetry.durationLabel}
          </div>
          <div className="mt-1 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
            {running
              ? gt("Attempt #{attempt} · running", { attempt: delegation?.attempt ?? 1 })
              : gt("Attempt #{attempt} · {status}", {
                  attempt: delegation?.attempt ?? 1,
                  status: delegation?.status ?? work?.status ?? "idle",
                })}
          </div>
        </div>

        <div>
          <div className="text-xs whitespace-nowrap text-muted-foreground">
            <T>Context</T>
          </div>
          <div className="mt-1 text-2xl leading-tight font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums">
            {telemetry.usedTokens !== null ? (
              <>
                {formatCompactTokens(telemetry.usedTokens)}
                {telemetry.maxTokens !== null ? (
                  <span className="text-base font-normal text-muted-foreground/75">
                    {" "}
                    / {formatCompactTokens(telemetry.maxTokens)}
                  </span>
                ) : null}
              </>
            ) : (
              "-"
            )}
          </div>
          <div className="mt-1 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
            {telemetry.outputTokens !== null
              ? gt("Output {out} tokens", { out: formatCompactTokens(telemetry.outputTokens) })
              : gt("Live token telemetry")}
          </div>
        </div>

        <div>
          <div className="text-xs whitespace-nowrap text-muted-foreground">
            <T>Cache hit</T>
          </div>
          <div className="mt-1 text-2xl leading-tight font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums">
            {telemetry.cacheHitPercent !== null ? `${telemetry.cacheHitPercent}%` : "-"}
          </div>
          <div className="mt-1 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
            {telemetry.cachedInputTokens !== null
              ? gt("Prefix hit {tokens} tokens", {
                  tokens: formatCompactTokens(telemetry.cachedInputTokens),
                })
              : gt("No prefix cache reported")}
          </div>
        </div>
      </div>

      {telemetry.segments.length > 0 ? (
        <>
          <div
            aria-label={gt("Telemetry composition ruler")}
            className="flex h-[5px] w-full gap-0.5 overflow-hidden rounded-full"
          >
            {telemetry.segments.map((seg) => (
              <div
                key={seg.id}
                style={{ width: `${seg.percentage}%` }}
                className={cn(
                  "h-[5px] rounded-full",
                  RULER_TONE_CLASSES[seg.toneIndex % RULER_TONE_CLASSES.length],
                )}
              />
            ))}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-4 text-xs text-muted-foreground tabular-nums">
            {telemetry.segments.map((seg) => (
              <span key={seg.id} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <i
                  className={cn(
                    "inline-block size-1.5 shrink-0 rounded-full",
                    RULER_TONE_CLASSES[seg.toneIndex % RULER_TONE_CLASSES.length],
                  )}
                />
                <span>{renderSegmentLabel(seg.id, seg.valueLabel, gt)}</span>
              </span>
            ))}
          </div>
        </>
      ) : null}

      {work?.delegation?.repairNote ? (
        <div className={cn(SILAN_USER_BUBBLE_CLASS, "mt-4 ms-auto max-w-[85%] text-xs")}>
          {work.delegation.repairNote}
        </div>
      ) : null}

      <div className="relative mt-5 flex flex-col gap-3.5 ps-5 before:absolute before:start-1 before:top-2 before:bottom-2 before:w-px before:bg-border">
        {setupStatus ? (
          <div className="relative">
            <span
              aria-hidden="true"
              className={cn(
                "absolute -start-[18.5px] top-[7px] size-1.5 rounded-full ring-2 ring-background",
                setupStatus.phase === "failed"
                  ? "bg-silan-danger"
                  : setupStatus.phase === "ready"
                    ? "bg-muted-foreground/65"
                    : "bg-foreground",
              )}
            />
            <div className="flex items-baseline justify-between gap-2.5">
              <span className="text-xs text-foreground">
                <span className="me-1.5 font-medium">
                  {setupStatus.phase === "failed"
                    ? gt("Setup failed")
                    : setupStatus.phase === "ready"
                      ? gt("Workspace ready")
                      : gt("Preparing workspace")}
                </span>
                {setupStatus.summary ?? ""}
              </span>
            </div>
            {setupStatus.tail ? (
              <pre
                data-silan-mono=""
                className="mt-1.5 max-h-28 overflow-auto rounded-lg bg-silan-mist px-2.5 py-2 text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap"
              >
                {setupStatus.tail}
              </pre>
            ) : null}
          </div>
        ) : null}

        {progress?.latestThoughtSummary ? (
          <div className="relative">
            <span
              aria-hidden="true"
              className="absolute -start-[18.5px] top-[7px] size-1.5 rounded-full bg-foreground ring-2 ring-background"
            />
            <div className="text-xs text-foreground">
              <span className="me-1.5 font-medium">
                <T>Reasoning</T>
              </span>
              <span className="text-muted-foreground">{progress.latestThoughtSummary}</span>
            </div>
          </div>
        ) : null}

        {activeActivity ? (
          <div className="relative">
            <span
              aria-hidden="true"
              className="absolute -start-[18.5px] top-[7px] size-1.5 rounded-full bg-foreground ring-2 ring-background"
            />
            <div className="flex items-baseline justify-between gap-2.5">
              <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-foreground">
                <span aria-hidden="true" data-silan-spin-ring="" />
                <span className="font-medium">{activeActivity.label}</span>
                {activeActivity.detail ? (
                  <span data-silan-mono="" className="text-xs text-muted-foreground">
                    {activeActivity.detail}
                  </span>
                ) : null}
              </span>
              {activeElapsedLabel ? (
                <span
                  data-silan-mono=""
                  className="text-xs whitespace-nowrap text-muted-foreground tabular-nums"
                >
                  {activeElapsedLabel}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {recentActivities.map((act) => (
          <div key={act.id} className="relative">
            <span
              aria-hidden="true"
              className={cn(
                "absolute -start-[18.5px] top-[7px] size-1.5 rounded-full ring-2 ring-background",
                act.status === "failed" || act.kind === "error"
                  ? "bg-silan-danger"
                  : act.kind === "file" || act.kind === "thinking"
                    ? "bg-foreground"
                    : "bg-muted-foreground/60",
              )}
            />
            <div className="flex flex-wrap items-baseline justify-between gap-2.5">
              <span className="text-xs text-foreground">
                <span className="me-1.5 font-medium">
                  {act.kind === "file"
                    ? gt("Edit", { $context: "silan work trace verb" })
                    : act.kind === "command"
                      ? gt("Command", { $context: "silan work trace verb" })
                      : act.kind === "thinking"
                        ? gt("Reasoning", { $context: "silan work trace verb" })
                        : act.kind === "error"
                          ? gt("Error", { $context: "silan work trace verb" })
                          : gt("Tool", { $context: "silan work trace verb" })}
                </span>
                {act.targetPath ? (
                  <button
                    type="button"
                    data-silan-mono=""
                    onClick={() => onJumpToDiff(act.targetPath!)}
                    className="cursor-pointer rounded-md bg-silan-mist px-1.5 py-0.5 text-2xs text-foreground transition-colors hover:bg-silan-row-on"
                  >
                    {extractWorkFileBasename(act.targetPath)} ↗
                  </button>
                ) : (
                  <span className="text-muted-foreground">{act.title}</span>
                )}
                {act.additions !== undefined || act.deletions !== undefined ? (
                  <span data-silan-mono="" className="ms-2 text-xs tabular-nums">
                    <span className="text-silan-ok-foreground">+{act.additions ?? 0}</span>{" "}
                    <span className="text-destructive-foreground">−{act.deletions ?? 0}</span>
                  </span>
                ) : null}
              </span>
              {act.exitCode !== undefined && act.exitCode !== 0 ? (
                <span data-silan-mono="" className="text-xs text-destructive-foreground">
                  exit {act.exitCode}
                </span>
              ) : null}
            </div>
            {act.outputTail ? (
              <pre
                data-silan-mono=""
                className="mt-1.5 max-h-24 overflow-auto rounded-lg bg-silan-mist px-2.5 py-1.5 text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap"
              >
                {act.outputTail}
              </pre>
            ) : null}
          </div>
        ))}

        {progress?.steps?.length
          ? (() => {
              const seen = new Map<string, number>();
              const keyedSteps = progress.steps.map((step) => {
                const count = (seen.get(step.text) ?? 0) + 1;
                seen.set(step.text, count);
                return { stepKey: `${step.status}:${step.text}:${count}`, step };
              });
              return (
                <div className="relative flex flex-col gap-1.5 pt-1 text-xs">
                  <span
                    aria-hidden="true"
                    className="absolute -start-[18.5px] top-[11px] size-1.5 rounded-full bg-muted-foreground/60 ring-2 ring-background"
                  />
                  {keyedSteps.map(({ stepKey, step }) => {
                    const { label, command } = splitWorkStepCommand(step.text);
                    return (
                      <div
                        key={stepKey}
                        className={cn(
                          "flex flex-wrap items-center gap-1.5",
                          step.status === "running"
                            ? "font-medium text-foreground"
                            : "text-muted-foreground",
                        )}
                      >
                        {step.status === "completed" ? (
                          <CheckIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-silan-ok-foreground"
                          />
                        ) : step.status === "running" ? (
                          <span aria-hidden="true" data-silan-spin-ring="" />
                        ) : (
                          <CircleIcon
                            aria-hidden="true"
                            className="size-3 shrink-0 text-muted-foreground/60"
                          />
                        )}
                        <span>{label}</span>
                        {command ? (
                          <code
                            data-silan-mono=""
                            className="rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs text-muted-foreground"
                          >
                            {command}
                          </code>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              );
            })()
          : null}

        {progress?.tests && progress.tests.total > 0 ? (
          <div className="relative text-xs text-muted-foreground tabular-nums">
            <span
              aria-hidden="true"
              className="absolute -start-[18.5px] top-[6px] size-1.5 rounded-full bg-silan-ok ring-2 ring-background"
            />
            <span data-silan-mono="">
              {gt("Tests {passed}/{total} passed", {
                passed: progress.tests.passed,
                total: progress.tests.total,
              })}
            </span>
          </div>
        ) : null}

        {!setupStatus &&
        !progress?.latestThoughtSummary &&
        !activeActivity &&
        recentActivities.length === 0 &&
        !progress?.steps?.length ? (
          <div className="relative text-xs text-muted-foreground">
            <span
              aria-hidden="true"
              className="absolute -start-[18.5px] top-[6px] size-1.5 rounded-full bg-muted-foreground/60 ring-2 ring-background"
            />
            {work?.goal ? (
              <p className="m-0 leading-relaxed whitespace-pre-wrap">{work.goal}</p>
            ) : running ? (
              <T>Running in an isolated workspace…</T>
            ) : (
              <T>No execution telemetry recorded yet.</T>
            )}
          </div>
        ) : null}
      </div>

      {finalMessage ? (
        <div className="mt-5 border-t border-border/65 pt-4 text-xs leading-relaxed text-foreground">
          <ChatMarkdown text={finalMessage} cwd={workspaceRoot} />
        </div>
      ) : null}
    </div>
  );
}
