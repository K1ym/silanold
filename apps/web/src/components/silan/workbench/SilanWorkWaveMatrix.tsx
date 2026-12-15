import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";
import { ModelVendorIcon } from "../ModelVendorIcon";
import { SilanSwimlaneTrack } from "../viz";
import { InlineButton } from "../../ui/button";
import { cn, randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  formatWorkRunnerName,
  resolveWorkProviderDriverKind,
} from "../../../silan/chat/thinking/WorkApproval.logic";
import { SilanMicroDiffBar } from "../../../silan/chat/inlineBlocks/SilanMicroDiffBar";
import {
  buildWorkHealthMatrixRows,
  extractPendingBlindReviewDecisions,
  shouldShowWorkWaveMatrix,
  type PendingBlindReviewDecisionItem,
  type WorkHealthMatrixRow,
} from "../../../silan/chat/inlineBlocks/workWaveMatrix.logic";

const fallbackAllowAtom = Atom.make(false);
const fallbackValidationAtom = Atom.make<
  { readonly phase: string; readonly status: string } | undefined
>(undefined);

export function SilanWorkWaveMatrix({
  environmentId,
  works,
  progressByWorkId,
  selectedWorkId,
  onSelectWork,
  onRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly works: ReadonlyArray<SilanWork>;
  readonly progressByWorkId?: ReadonlyMap<SilanWorkId, SilanWorkProgress | undefined> | undefined;
  readonly selectedWorkId?: SilanWorkId | null | undefined;
  readonly onSelectWork: (work: SilanWork) => void;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const showTable = shouldShowWorkWaveMatrix(works);
  const pendingDecisions = extractPendingBlindReviewDecisions(works);

  if (!showTable && pendingDecisions.length === 0) {
    return null;
  }

  const rows = showTable ? buildWorkHealthMatrixRows(works, undefined, progressByWorkId) : [];

  return (
    <div className="flex flex-col gap-4">
      {rows.length > 0 ? (
        <div
          data-silan-wave-matrix=""
          className="w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <table
            aria-label={gt("Delegated task health matrix", {
              $context: "silan health matrix aria",
            })}
            className="w-full min-w-136 border-collapse text-start tabular-nums"
          >
            <thead>
              <tr>
                <th className="border-b border-border/70 pr-2.5 pb-2 text-2xs font-normal whitespace-nowrap text-muted-foreground">
                  {gt("Task", { $context: "silan health matrix column" })}
                </th>
                <th className="border-b border-border/70 pr-2.5 pb-2 text-2xs font-normal whitespace-nowrap text-muted-foreground">
                  {gt("Changes", { $context: "silan health matrix column" })}
                </th>
                <th className="border-b border-border/70 pr-2.5 pb-2 text-2xs font-normal whitespace-nowrap text-muted-foreground">
                  {gt("Blind review", { $context: "silan health matrix column" })}
                </th>
                <th className="border-b border-border/70 pr-2.5 pb-2 text-2xs font-normal whitespace-nowrap text-muted-foreground">
                  {gt("Gate", { $context: "silan health matrix column" })}
                </th>
                <th className="border-b border-border/70 pr-2.5 pb-2 text-2xs font-normal whitespace-nowrap text-muted-foreground">
                  {gt("Eval", { $context: "silan health matrix column" })}
                </th>
                <th className="border-b border-border/70 pb-2 text-end text-2xs font-normal whitespace-nowrap text-muted-foreground">
                  {gt("Commits", { $context: "silan health matrix column" })}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <HealthMatrixTableRow
                  key={row.work.id}
                  environmentId={environmentId}
                  row={row}
                  highlighted={selectedWorkId === row.work.id}
                  onSelect={() => onSelectWork(row.work)}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {pendingDecisions.map((item) => (
        <InlineBlindReviewDecisionBlock
          key={`${item.work.id}:${item.receipt.reviewId}`}
          environmentId={environmentId}
          item={item}
          onRefresh={onRefresh}
        />
      ))}
    </div>
  );
}

function HealthMatrixTableRow({
  environmentId,
  row,
  highlighted,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: WorkHealthMatrixRow;
  readonly highlighted: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const hasValidationAtom = typeof silan.workValidationProgress === "function";
  const liveBlind = useAtomValue(
    hasValidationAtom
      ? silan.workValidationProgress(environmentId, { workId: row.work.id, kind: "blindReview" })
      : fallbackValidationAtom,
  );
  const liveGate = useAtomValue(
    hasValidationAtom
      ? silan.workValidationProgress(environmentId, { workId: row.work.id, kind: "gate" })
      : fallbackValidationAtom,
  );
  const liveEval = useAtomValue(
    hasValidationAtom
      ? silan.workValidationProgress(environmentId, { workId: row.work.id, kind: "eval" })
      : fallbackValidationAtom,
  );
  const blindCell =
    liveBlind?.status === "running" ? ({ kind: "running" } as const) : row.blindReview;
  const gateCell =
    liveGate?.status === "running"
      ? ({ kind: "running", phase: liveGate.phase } as const)
      : row.gate;
  const evalCell = liveEval?.status === "running" ? ({ kind: "running" } as const) : row.eval;

  const renderBlindCell = () => {
    switch (blindCell.kind) {
      case "running":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-foreground"
            />
            <span>{gt("Reviewing", { $context: "silan matrix blind review" })}</span>
          </span>
        );
      case "needs_decision":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-silan-ochre-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre"
            />
            <span>{gt("1 pending", { $context: "silan matrix blind review" })}</span>
          </span>
        );
      case "decided":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ok"
            />
            <span>{gt("Decided", { $context: "silan matrix blind review" })}</span>
          </span>
        );
      case "approved":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ok"
            />
            <span>
              {blindCell.reVerified
                ? gt("Re-verified", { $context: "silan matrix blind review" })
                : gt("Approved", { $context: "silan matrix blind review" })}
            </span>
          </span>
        );
      case "changes_requested":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-silan-ochre-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre"
            />
            <span>{gt("Needs rework", { $context: "silan matrix blind review" })}</span>
          </span>
        );
      case "none":
        return <span className="text-muted-foreground">·</span>;
    }
  };

  const renderGateCell = () => {
    switch (gateCell.kind) {
      case "running":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-foreground"
            />
            <span>{gt("Running", { $context: "silan matrix gate" })}</span>
          </span>
        );
      case "passed":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ok"
            />
            <span>
              {gateCell.countBadge
                ? gt("{badge} passed", {
                    badge: gateCell.countBadge,
                    $context: "silan matrix gate",
                  })
                : gt("Passed", { $context: "silan matrix gate" })}
            </span>
          </span>
        );
      case "failed":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-destructive-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-silan-danger"
            />
            <span>{gt("Failed", { $context: "silan status label" })}</span>
          </span>
        );
      case "stale":
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-silan-ochre-foreground">
            <i
              aria-hidden="true"
              className="inline-block size-1.5 shrink-0 rounded-full bg-silan-ochre"
            />
            <span>{gt("Outdated", { $context: "silan matrix gate" })}</span>
          </span>
        );
      case "none":
        return <span className="text-muted-foreground">·</span>;
    }
  };

  const renderEvalCell = () => {
    if (evalCell.kind === "none") return <span className="text-muted-foreground">·</span>;
    if (evalCell.kind === "running") {
      return <span>{gt("Evaluating", { $context: "silan matrix eval" })}</span>;
    }
    const countLabel =
      evalCell.totalCases > 0
        ? `${evalCell.passedCases}/${evalCell.totalCases}`
        : evalCell.allPassed
          ? gt("Passed", { $context: "silan matrix eval" })
          : gt("Failed", { $context: "silan status label" });
    const deltaLabel =
      evalCell.deltaPercent !== null && evalCell.deltaPercent !== 0
        ? ` (${evalCell.deltaPercent > 0 ? "+" : ""}${evalCell.deltaPercent}%)`
        : "";
    return (
      <span
        data-silan-mono=""
        className={evalCell.allPassed ? "text-foreground" : "text-destructive-foreground"}
      >
        {countLabel}
        {deltaLabel}
      </span>
    );
  };

  const lineageText =
    row.lineage.baseSha && row.lineage.headSha
      ? `${row.lineage.baseSha} → ${row.lineage.headSha}`
      : (row.lineage.headSha ?? "·");
  const rowInstanceId = row.work.delegation?.instanceId ?? row.work.approval?.selectedInstanceId;
  const rowDriverKind = rowInstanceId ? resolveWorkProviderDriverKind(rowInstanceId) : null;
  const rowRunnerName = rowInstanceId ? formatWorkRunnerName(rowInstanceId) : null;
  const rowModelId =
    row.work.delegation?.actualModel ??
    row.work.delegation?.model ??
    row.work.approval?.selectedModel ??
    null;

  return (
    <tr
      tabIndex={0}
      data-highlighted={highlighted ? "true" : undefined}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      className={cn(
        "cursor-pointer text-xs transition-colors outline-none hover:bg-silan-row focus-visible:bg-silan-row",
        highlighted && "bg-silan-row",
      )}
    >
      <td className="max-w-56 border-b border-border/45 py-2 pr-2.5">
        <div className="flex items-center gap-1.5 font-medium whitespace-nowrap text-foreground">
          {rowDriverKind && rowRunnerName ? (
            <ProviderInstanceIcon
              driverKind={rowDriverKind}
              displayName={rowRunnerName}
              badgeContent="none"
              size="compact"
              iconClassName="size-3"
            />
          ) : rowModelId ? (
            <ModelVendorIcon modelId={rowModelId} className="size-3" />
          ) : null}
          <span className="truncate">{row.work.title}</span>
        </div>
        <div className="mt-0.5 max-w-44">
          <SilanSwimlaneTrack
            endRatio={
              row.lineage.mergedSha
                ? 0.94
                : gateCell.kind === "passed"
                  ? 0.84
                  : gateCell.kind === "running" || blindCell.kind === "running"
                    ? 0.62
                    : 0.48
            }
            reworkRatio={(row.work.delegation?.attempt ?? 1) >= 2 ? 0.45 : null}
            reworkLabel={
              (row.work.delegation?.attempt ?? 1) >= 2
                ? `#${String(row.work.delegation?.attempt ?? 2)}`
                : undefined
            }
            statusLabel={
              row.lineage.mergedSha
                ? gt("Merged", { $context: "silan swimlane status" })
                : gateCell.kind === "failed"
                  ? gt("Needs fix", { $context: "silan swimlane status" })
                  : gateCell.kind === "passed"
                    ? gt("Checked", { $context: "silan swimlane status" })
                    : gt("Active", { $context: "silan swimlane status" })
            }
            tone={
              gateCell.kind === "failed"
                ? "danger"
                : blindCell.kind === "needs_decision"
                  ? "ochre"
                  : gateCell.kind === "running"
                    ? "cobalt"
                    : "ok"
            }
          />
        </div>
      </td>
      <td
        data-silan-mono=""
        className="border-b border-border/45 py-2.5 pr-2.5 whitespace-nowrap text-muted-foreground"
      >
        {row.diff.hasLineCounts ? (
          <span className="inline-flex items-center gap-1.5">
            <SilanMicroDiffBar
              insertions={row.diff.insertions}
              deletions={row.diff.deletions}
              widths={row.diff.bar}
            />
            <span className="text-silan-ok-foreground">+{row.diff.insertions}</span>
            <span className="text-silan-danger">−{row.diff.deletions}</span>
          </span>
        ) : row.diff.filesCount > 0 ? (
          <span>
            {gt("{count, plural, one {# file} other {# files}}", {
              count: row.diff.filesCount,
              $context: "silan matrix file count",
            })}
          </span>
        ) : (
          <span>·</span>
        )}
      </td>
      <td className="border-b border-border/45 py-2.5 pr-2.5 whitespace-nowrap text-muted-foreground">
        {renderBlindCell()}
      </td>
      <td className="border-b border-border/45 py-2.5 pr-2.5 whitespace-nowrap text-muted-foreground">
        {renderGateCell()}
      </td>
      <td className="border-b border-border/45 py-2.5 pr-2.5 whitespace-nowrap text-muted-foreground">
        {renderEvalCell()}
      </td>
      <td
        data-silan-mono=""
        className={cn(
          "border-b border-border/45 py-2.5 text-end whitespace-nowrap",
          row.lineage.mergedSha ? "text-silan-ok-foreground" : "text-foreground",
        )}
      >
        {lineageText}
      </td>
    </tr>
  );
}

function InlineBlindReviewDecisionBlock({
  environmentId,
  item,
  onRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: PendingBlindReviewDecisionItem;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const canDecide = useAtomValue(
    typeof silan.decideWorkBlindReview?.permissionAtom === "function"
      ? silan.decideWorkBlindReview.permissionAtom(environmentId)
      : fallbackAllowAtom,
  );
  const decideBlindReview = useAtomCommand(silan.decideWorkBlindReview, {
    label: "silan.decideWorkBlindReview",
    reportFailure: false,
  });
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);

  const options = item.receipt.ownerDecisionOptions;

  const submitChoice = async (
    decision: { readonly kind: "choose"; readonly optionId: string } | { readonly kind: "rework" },
  ) => {
    if (submitting || !canDecide) return;
    if (decision.kind === "choose") {
      setSelectedOptionId(decision.optionId);
    }
    setSubmitting(true);
    setFailed(false);
    const result = await decideBlindReview({
      environmentId,
      input: {
        conversationId: item.work.conversationId,
        workId: item.work.id,
        expectedRevision: item.work.revision,
        commandId: CommandId.make(randomUUID()),
        attempt: item.attempt,
        headCommit: item.headCommit,
        reviewId: item.receipt.reviewId,
        decision,
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      setFailed(true);
      return;
    }
    onRefresh();
  };

  return (
    <section
      role="region"
      data-silan-blind-review-decision={item.work.id}
      aria-label={`${item.work.title} · ${gt("Blind review route choice", { $context: "silan blind review choice aria" })}`}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        const digit = Number(event.key);
        if (Number.isInteger(digit) && digit >= 1 && digit <= options.length) {
          const picked = options[digit - 1];
          if (picked) {
            event.preventDefault();
            void submitChoice({ kind: "choose", optionId: picked.id });
          }
        }
      }}
      className="flex flex-col gap-2.5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2.5">
        <span className="text-sm font-medium whitespace-nowrap text-foreground">
          {item.work.title}
        </span>
        <span className="inline-flex items-center gap-3 text-xs whitespace-nowrap text-muted-foreground">
          <span>
            {gt("Press 1 / 2 or click a card to choose", {
              $context: "silan blind review choice hint",
            })}
          </span>
          {canDecide ? (
            <InlineButton
              tone="muted"
              disabled={submitting}
              onClick={() => void submitChoice({ kind: "rework" })}
            >
              <T context="silan blind review rework action">Request rework</T>
            </InlineButton>
          ) : null}
        </span>
      </div>

      {item.receipt.consensusSummary ? (
        <p className="text-xs leading-5 text-muted-foreground">{item.receipt.consensusSummary}</p>
      ) : null}

      <div
        role="radiogroup"
        aria-label={gt("Route options", { $context: "silan blind review options" })}
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        {options.map((option, idx) => {
          const checked = selectedOptionId === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={submitting || !canDecide}
              onClick={() => void submitChoice({ kind: "choose", optionId: option.id })}
              className={cn(
                "flex cursor-pointer flex-col gap-2 rounded-xl border bg-background p-3.5 text-start transition-[border-color,transform] duration-(--silan-dur-press,120ms) ease-out outline-none hover:border-foreground/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:scale-[0.99] disabled:pointer-events-none disabled:opacity-55 motion-reduce:transform-none",
                checked ? "border-foreground" : "border-border",
              )}
            >
              <div className="flex items-start justify-between gap-2.5">
                <div className="min-w-0">
                  <div className="text-xs leading-4.5 font-medium text-foreground">
                    [{idx + 1}] {option.label}
                  </div>
                  {option.rationale ? (
                    <div className="mt-1 text-2xs leading-4 text-muted-foreground">
                      {option.rationale}
                    </div>
                  ) : null}
                </div>
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                    checked ? "border-foreground" : "border-border",
                  )}
                >
                  {checked ? <span className="size-1.75 rounded-full bg-foreground" /> : null}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {failed ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          <T>Could not record this review decision. Try again.</T>
        </p>
      ) : null}
    </section>
  );
}
