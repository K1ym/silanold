import type { SilanCredentialSummary } from "@t3tools/contracts/silan/credentials";
import type { SilanWorkEvalReceipt } from "@t3tools/contracts/silan/work";
import { T, useGT } from "gt-react";

import { cn } from "../../../lib/utils";
import { Button, InlineButton } from "../../ui/button";
import { Input } from "../../ui/input";
import { shortGitSha } from "../SilanWorkGitHandoffPanel.logic";
import { deriveEvalComparisonView, type WorkEvalStatus } from "./workValidation.logic";

export function WorkEvalComparisonSection({
  evalStatus,
  activeEvalReceipt,
  isMerged,
  canRunEval,
  canCancelValidation,
  evalRunning,
  evalPhase,
  evalConfigOpen,
  onToggleEvalConfig,
  evalProfileId,
  onChangeEvalProfileId,
  evalCasesRaw,
  onChangeEvalCasesRaw,
  evalCredentialId,
  onChangeEvalCredentialId,
  eligibleCredentials,
  externalBusy,
  onStartEval,
  onCancelEval,
}: {
  readonly evalStatus: WorkEvalStatus;
  readonly activeEvalReceipt: SilanWorkEvalReceipt | null;
  readonly isMerged: boolean;
  readonly canRunEval: boolean;
  readonly canCancelValidation: boolean;
  readonly evalRunning: boolean;
  readonly evalPhase: string | null;
  readonly evalConfigOpen: boolean;
  readonly onToggleEvalConfig: () => void;
  readonly evalProfileId: string;
  readonly onChangeEvalProfileId: (val: string) => void;
  readonly evalCasesRaw: string;
  readonly onChangeEvalCasesRaw: (val: string) => void;
  readonly evalCredentialId: string;
  readonly onChangeEvalCredentialId: (val: string) => void;
  readonly eligibleCredentials: ReadonlyArray<SilanCredentialSummary>;
  readonly externalBusy: boolean;
  readonly onStartEval: () => void;
  readonly onCancelEval: () => void;
}) {
  const gt = useGT();
  const evalView = activeEvalReceipt ? deriveEvalComparisonView(activeEvalReceipt) : null;

  return (
    <div data-testid="silan-ab-eval-section">
      <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-2.5">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="text-sm font-medium whitespace-nowrap text-foreground">
            <T>Same-batch A/B baseline evals</T>
          </span>
          {evalStatus.kind === "stale" ? (
            <span className="text-xs text-silan-ochre-foreground">
              {gt("Stale ({sha})", { sha: shortGitSha(evalStatus.latestReceipt.headCommit) })}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="inline-block h-1 w-3 rounded-xs bg-muted-foreground/35" />
            <span>
              <T>Baseline</T>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="inline-block h-1.5 w-3 rounded-xs bg-foreground" />
            <span>
              <T>Current branch</T>
            </span>
          </span>
          {!isMerged && canRunEval ? (
            evalRunning && canCancelValidation ? (
              <Button type="button" size="xs" variant="secondary" onClick={onCancelEval}>
                <T>Cancel eval</T>
              </Button>
            ) : (
              <InlineButton tone="muted" onClick={onToggleEvalConfig}>
                {evalConfigOpen ? <T>Close</T> : <T>Run A/B eval</T>}
              </InlineButton>
            )
          ) : null}
        </div>
      </div>

      {evalConfigOpen && !isMerged ? (
        <div className="mb-4 rounded-lg border border-border/70 bg-silan-mist p-3 text-xs">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-2xs text-muted-foreground">
                <T>Eval profile</T>
              </label>
              <Input
                size="sm"
                value={evalProfileId}
                onChange={(e) => onChangeEvalProfileId(e.target.value)}
                placeholder="smoke"
              />
            </div>
            <div>
              <label className="mb-1 block text-2xs text-muted-foreground">
                <T>Case IDs</T>
              </label>
              <Input
                size="sm"
                value={evalCasesRaw}
                onChange={(e) => onChangeEvalCasesRaw(e.target.value)}
                placeholder="continuity"
              />
            </div>
            <div>
              <label className="mb-1 block text-2xs text-muted-foreground">
                <T>Credential</T>
              </label>
              <select
                value={evalCredentialId}
                onChange={(e) => onChangeEvalCredentialId(e.target.value)}
                className="h-7 w-full rounded-md border border-border/80 bg-background px-2 text-xs text-foreground outline-none"
              >
                <option value="">{gt("Select credential")}</option>
                {eligibleCredentials.map((cred) => (
                  <option key={cred.id} value={cred.id}>
                    {cred.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="mt-2.5 flex justify-end">
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={evalRunning || externalBusy}
              onClick={onStartEval}
            >
              <T>Start A/B eval</T>
            </Button>
          </div>
        </div>
      ) : null}

      {evalRunning ? (
        <div className="mb-3 rounded-lg border border-border/70 bg-silan-mist px-3.5 py-2.5 text-xs text-muted-foreground">
          <div className="flex items-center gap-2 text-foreground">
            <span aria-hidden="true" data-silan-spin-ring="" />
            <span>
              {gt("Running batch evaluation ({phase})…", {
                phase: evalPhase ?? "preparing",
              })}
            </span>
          </div>
        </div>
      ) : null}

      {evalView && activeEvalReceipt ? (
        <>
          <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <div className="text-xs whitespace-nowrap text-muted-foreground">
                <T>Suite pass rate</T>
              </div>
              <div className="mt-1 text-2xl leading-tight font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums">
                {evalView.baselinePct !== null && evalView.candidatePct !== null ? (
                  <>
                    {evalView.baselinePct}%{" "}
                    <span className="font-normal text-muted-foreground/70">→</span>{" "}
                    {evalView.candidatePct}%
                  </>
                ) : evalView.candidatePct !== null ? (
                  `${evalView.candidatePct}%`
                ) : (
                  "-"
                )}
              </div>
              <div className="mt-1 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
                {evalView.deltaPct !== null ? (
                  <span
                    className={
                      evalView.deltaPct >= 0
                        ? "text-silan-ok-foreground"
                        : "text-destructive-foreground"
                    }
                  >
                    {evalView.deltaPct >= 0 ? `+${evalView.deltaPct}%` : `${evalView.deltaPct}%`}{" "}
                    ·{" "}
                  </span>
                ) : null}
                {gt("{passed}/{total} cases clean", {
                  passed: evalView.passedCases,
                  total: evalView.totalCases,
                })}
              </div>
            </div>

            <div>
              <div className="text-xs whitespace-nowrap text-muted-foreground">
                <T>Regressions</T>
              </div>
              <div className="mt-1 text-2xl leading-tight font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums">
                {evalView.regressionCount}
              </div>
              <div className="mt-1 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
                {gt("Profile {profile} · {sec}s", {
                  profile: activeEvalReceipt.profileId,
                  sec: (activeEvalReceipt.durationMs / 1000).toFixed(1),
                })}
              </div>
            </div>

            <div>
              <div className="text-xs whitespace-nowrap text-muted-foreground">
                <T>Safety boundary</T>
              </div>
              <div className="mt-1 text-2xl leading-tight font-medium tracking-tight whitespace-nowrap text-foreground tabular-nums">
                {evalView.safetyFailureCount}
              </div>
              <div className="mt-1 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
                {evalView.safetyFailureCount === 0
                  ? gt("Zero boundary violations")
                  : gt("{count} safety failures", { count: evalView.safetyFailureCount })}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3.5">
            {evalView.rows.map((row) => (
              <div key={row.id} className="grid grid-cols-[116px_1fr_132px] items-center gap-3">
                <span className="truncate text-xs whitespace-nowrap text-foreground">
                  {row.label}
                </span>
                <div className="flex flex-col gap-0.75">
                  <div className="h-1 w-full overflow-hidden rounded-full bg-silan-row">
                    <div
                      style={{ width: `${row.baselinePct}%` }}
                      className="h-1 rounded-full bg-muted-foreground/35"
                    />
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-silan-row">
                    <div
                      style={{ width: `${row.candidatePct}%` }}
                      className={cn(
                        "h-1.5 rounded-full",
                        row.regression ? "bg-silan-danger" : "bg-foreground",
                      )}
                    />
                  </div>
                </div>
                <span
                  data-silan-mono=""
                  className={cn(
                    "text-end text-xs font-medium whitespace-nowrap tabular-nums",
                    row.regression ? "text-destructive-foreground" : "text-silan-ok-foreground",
                  )}
                >
                  <span className="me-2 font-normal text-muted-foreground/75">{row.pairText}</span>
                  {row.deltaText}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : !evalRunning ? (
        <p className="text-xs text-muted-foreground">
          <T>No batch A/B evaluation receipt recorded for this commit yet.</T>
        </p>
      ) : null}
    </div>
  );
}
