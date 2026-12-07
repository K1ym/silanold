import type { SilanWorkBlindReviewReceipt } from "@t3tools/contracts/silan/work";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { SilanPinnedCodeLens, SilanProportionalStrip } from "../viz";
import {
  buildBlindReviewMatrixRows,
  computeBlindReviewConsensus,
  formatBlindReviewReworkInstructions,
} from "./workValidation.logic";

export function WorkBlindReviewReceiptView({
  receipt,
  canDecideReview,
  busy,
  onChooseOption,
  onJumpToDiff,
  onRequestRework,
}: {
  readonly receipt: SilanWorkBlindReviewReceipt;
  readonly canDecideReview: boolean;
  readonly busy: boolean;
  readonly onChooseOption: (optionId: string) => void;
  readonly onJumpToDiff: (filePath: string, line?: number) => void;
  readonly onRequestRework: (options: {
    readonly instructions: string;
    readonly blindReviewId?: string;
  }) => void;
}) {
  const gt = useGT();
  const [roundsExpanded, setRoundsExpanded] = useState(false);

  const consensus = computeBlindReviewConsensus(receipt);
  const matrixRows = buildBlindReviewMatrixRows(receipt);
  const seat1Model =
    receipt.round2[0]?.selection.model ?? receipt.round1[0]?.selection.model ?? gt("Reviewer 1");
  const seat2Model =
    receipt.round2[1]?.selection.model ?? receipt.round1[1]?.selection.model ?? gt("Reviewer 2");

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <span
            data-testid="silan-blind-consensus-kpi"
            className="text-2xl leading-none font-medium tracking-tight text-foreground tabular-nums"
          >
            {consensus.consensusPercent}%
          </span>
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            <T>Two-round consensus</T>
          </span>
        </div>
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          <T>Round 1 sealed · Round 2 cross-examined</T>
        </span>
      </div>

      <SilanProportionalStrip
        className="mt-3"
        height="compact"
        ariaLabel={gt("Cross-review agreement summary")}
        segments={[
          ...(consensus.passedWidthPct > 0
            ? [
                {
                  id: "passed",
                  label: gt("Agreed clean"),
                  weight: consensus.passedWidthPct,
                  tone: "neutral" as const,
                },
              ]
            : []),
          ...(consensus.tradeoffWidthPct > 0
            ? [
                {
                  id: "tradeoff",
                  label: gt("Needs your choice"),
                  weight: consensus.tradeoffWidthPct,
                  tone: "ochre" as const,
                },
              ]
            : []),
          ...(consensus.defectWidthPct > 0
            ? [
                {
                  id: "defect",
                  label: gt("Needs update"),
                  weight: consensus.defectWidthPct,
                  tone: "danger" as const,
                },
              ]
            : []),
        ]}
      />

      {receipt.blockingFindings.length > 0 ? (
        <div className="mt-3 flex flex-col gap-2.5">
          {receipt.blockingFindings.slice(0, 2).map((finding) => (
            <SilanPinnedCodeLens
              key={finding.id}
              filePath={
                finding.file
                  ? finding.lineStart > 0
                    ? `${finding.file}:${finding.lineStart}`
                    : finding.file
                  : gt("Flagged during cross-review")
              }
              lines={
                finding.lineStart > 0
                  ? [
                      {
                        newLine: finding.lineStart,
                        kind: "highlight",
                        text: finding.claim,
                      },
                    ]
                  : []
              }
              noteTone="ochre"
              noteTitle={finding.claim}
              noteBody={finding.evidence}
              actionSlot={
                finding.file ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() =>
                      onJumpToDiff(
                        finding.file,
                        finding.lineStart > 0 ? finding.lineStart : undefined,
                      )
                    }
                  >
                    <T>View code</T>
                  </Button>
                ) : undefined
              }
            />
          ))}
        </div>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center gap-4 text-xs text-muted-foreground tabular-nums">
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <i className="inline-block size-1.5 shrink-0 rounded-full bg-foreground" />
          <span>{gt("{count} agreed clean", { count: consensus.passedCount })}</span>
        </span>
        {consensus.tradeoffCount > 0 ? (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <i className="inline-block size-1.5 shrink-0 rounded-full bg-muted-foreground/55" />
            <span>{gt("{count} route trade-off", { count: consensus.tradeoffCount })}</span>
          </span>
        ) : null}
        {consensus.defectCount > 0 ? (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <i className="inline-block size-1.5 shrink-0 rounded-full bg-silan-danger" />
            <span>{gt("{count} blocking fix", { count: consensus.defectCount })}</span>
          </span>
        ) : null}
      </div>

      {matrixRows.length > 0 ? (
        <div className="mt-4 w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <table
            aria-label={gt("Reviewer alignment matrix")}
            className="w-full min-w-[500px] border-collapse text-start"
          >
            <thead>
              <tr className="border-b border-border/75 text-2xs font-normal text-muted-foreground">
                <th className="pr-3 pb-2 font-normal whitespace-nowrap">
                  <T>Aspect</T>
                </th>
                <th className="pr-3 pb-2 font-normal whitespace-nowrap">{seat1Model}</th>
                <th className="pr-3 pb-2 font-normal whitespace-nowrap">{seat2Model}</th>
                <th className="pb-2 text-end font-normal whitespace-nowrap">
                  <T>Convergence</T>
                </th>
              </tr>
            </thead>
            <tbody>
              {matrixRows.map((row) => (
                <tr key={row.key} className="border-b border-border/45 text-xs">
                  <td className="py-2.5 pr-3 align-middle font-medium whitespace-nowrap text-foreground">
                    <span>
                      {row.aspectKind === "tradeoff" ? (
                        <T>Route trade-off</T>
                      ) : row.aspectKind === "coverage" ? (
                        <T>Diff & boundary verification</T>
                      ) : (
                        row.aspectTitle
                      )}
                    </span>
                    {row.jumpFile ? (
                      <button
                        type="button"
                        data-silan-mono=""
                        onClick={() => onJumpToDiff(row.jumpFile!, row.jumpLine)}
                        className="ms-1.5 cursor-pointer rounded-md bg-silan-mist px-1.5 py-0.5 text-2xs font-normal text-foreground transition-colors hover:bg-silan-row-on"
                      >
                        {row.jumpLine ? `:${row.jumpLine}` : ""} ↗
                      </button>
                    ) : null}
                  </td>
                  <td className="max-w-52 truncate py-2.5 pr-3 align-middle text-muted-foreground">
                    {row.seat1Cell}
                  </td>
                  <td className="max-w-52 truncate py-2.5 pr-3 align-middle text-muted-foreground">
                    {row.seat2Cell}
                  </td>
                  <td className="py-2.5 text-end align-middle whitespace-nowrap">
                    <span
                      className={cn(
                        "inline-flex items-center justify-end gap-1.5 text-xs",
                        row.statusKind === "blocking"
                          ? "text-destructive-foreground"
                          : row.statusKind === "tradeoff"
                            ? "text-silan-ochre-foreground"
                            : "text-foreground",
                      )}
                    >
                      <i
                        className={cn(
                          "inline-block size-1.5 shrink-0 rounded-full",
                          row.statusKind === "blocking"
                            ? "bg-silan-danger"
                            : row.statusKind === "tradeoff"
                              ? "bg-silan-ochre"
                              : "bg-silan-ok",
                        )}
                      />
                      <span>
                        {row.statusKind === "blocking"
                          ? gt("Blocking fix")
                          : row.statusKind === "tradeoff"
                            ? gt("Needs your call")
                            : row.statusKind === "decided"
                              ? gt("Chosen · {label}", { label: row.statusDetail ?? "" })
                              : gt("Agreed clean")}
                      </span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={roundsExpanded}
          onClick={() => setRoundsExpanded((prev) => !prev)}
          className="-mx-1.5 inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground"
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3 transition-transform duration-150 ease-(--silan-ease-out)",
              roundsExpanded && "rotate-90",
            )}
          />
          <span>
            <T>Round 1 sealed notes → Round 2 cross-examination</T>
          </span>
        </button>

        {receipt.blockingFindings.length > 0 || receipt.verdict === "changes_requested" ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() =>
              onRequestRework({
                instructions: formatBlindReviewReworkInstructions(receipt),
                blindReviewId: receipt.reviewId,
              })
            }
          >
            <T>Send back to branch per blind review</T>
          </Button>
        ) : null}
      </div>

      <div
        data-open={roundsExpanded ? "true" : "false"}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-150 ease-(--silan-ease-out) motion-reduce:transition-none",
          roundsExpanded
            ? "grid-rows-[1fr] opacity-100"
            : "pointer-events-none grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="mt-2.5 flex flex-col gap-2 border-s border-border ps-3.5 text-xs leading-relaxed text-muted-foreground">
            {receipt.round1.map((seat) => (
              <div key={`r1:${seat.seatId}`}>
                <span className="font-medium text-foreground">
                  {gt("Round 1 sealed · {model}", { model: seat.selection.model })}
                </span>
                <span>：{seat.summary}</span>
              </div>
            ))}
            {receipt.consensusSummary ? (
              <div>
                <span className="font-medium text-foreground">
                  <T>Round 2 synthesis</T>
                </span>
                <span>：{receipt.consensusSummary}</span>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {receipt.ownerDecisionOptions.length >= 2 ? (
        <div className="mt-4">
          <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              <T>Route trade-off decision</T>
            </span>
            <span className="text-xs text-muted-foreground">
              <T>Select a card or press 1 / 2</T>
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label={gt("Route trade-off options")}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            {receipt.ownerDecisionOptions.slice(0, 2).map((opt, idx) => {
              const selected = receipt.ownerDecision === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={!canDecideReview || busy}
                  onClick={() => onChooseOption(opt.id)}
                  className={cn(
                    "flex cursor-pointer flex-col gap-2 rounded-lg border bg-background p-3.5 text-start transition-[border-color,transform] duration-120 ease-(--silan-ease-out) active:scale-[0.99] disabled:cursor-default",
                    selected
                      ? "border-foreground ring-1 ring-inset ring-foreground/60"
                      : "border-border hover:border-muted-foreground/60",
                  )}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="text-xs leading-snug font-medium text-foreground">
                        [{idx + 1}] {opt.label}
                      </div>
                      {opt.rationale ? (
                        <div className="mt-1 text-2xs leading-relaxed text-muted-foreground">
                          {opt.rationale}
                        </div>
                      ) : null}
                    </div>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                        selected ? "border-foreground" : "border-border",
                      )}
                    >
                      {selected ? <span className="size-[7px] rounded-full bg-foreground" /> : null}
                    </span>
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    {idx === 0 ? gt("Recommended approach") : gt("Alternative approach")}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
