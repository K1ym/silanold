import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanCredentialId,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanWork, SilanWorkGitHandoff } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { cn } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button, InlineButton } from "../../ui/button";
import { Input } from "../../ui/input";
import {
  extractWorkGitErrorReason,
  parseGateTargetPaths,
  readStoredWorkGateConfig,
  shortGitSha,
  writeStoredWorkGateConfig,
  type WorkGateStatus,
} from "../SilanWorkGitHandoffPanel.logic";
import { WorkEvalComparisonSection } from "./WorkEvalComparisonSection";
import {
  deriveGateWaterfallStages,
  formatGateFailureReworkInstructions,
  type GateWaterfallStageId,
  type WorkEvalStatus,
} from "./workValidation.logic";

const noPermissionAtom = Atom.make(false);
const emptyValidationAtom = Atom.make(undefined);

function renderWaterfallStageName(
  stageId: GateWaterfallStageId,
  gt: ReturnType<typeof useGT>,
): string {
  switch (stageId) {
    case "preparing":
      return gt("Workspace sync", { $context: "silan gate waterfall stage" });
    case "typecheck":
      return gt("Typecheck", { $context: "silan gate waterfall stage" });
    case "lint":
      return gt("Lint rules", { $context: "silan gate waterfall stage" });
    case "knip":
      return gt("Unused exports", { $context: "silan gate waterfall stage" });
    case "i18n":
      return gt("Translations", { $context: "silan gate waterfall stage" });
    case "tests":
      return gt("Targeted tests", { $context: "silan gate waterfall stage" });
  }
}

export function WorkValidationCharts({
  environmentId,
  work,
  gitHandoff,
  gateStatus,
  evalStatus,
  eligibleCredentials,
  externalBusy,
  onWorkUpdated,
  onRequestRework,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly gitHandoff: SilanWorkGitHandoff;
  readonly gateStatus: WorkGateStatus;
  readonly evalStatus: WorkEvalStatus;
  readonly eligibleCredentials: ReadonlyArray<SilanCredentialSummary>;
  readonly externalBusy: boolean;
  readonly onWorkUpdated?: ((updated: SilanWork) => void) | undefined;
  readonly onRequestRework: (options: {
    readonly instructions: string;
    readonly gateReceiptId?: string;
  }) => void;
}) {
  const gt = useGT();
  const isMerged = Boolean(work.delegation?.result?.mergeReceipt);

  const canStartGate = useAtomValue(
    typeof silan.startWorkGate?.permissionAtom === "function"
      ? silan.startWorkGate.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canRunEval = useAtomValue(
    typeof silan.runWorkEval?.permissionAtom === "function"
      ? silan.runWorkEval.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canCancelValidation = useAtomValue(
    typeof silan.cancelWorkValidation?.permissionAtom === "function"
      ? silan.cancelWorkValidation.permissionAtom(environmentId)
      : noPermissionAtom,
  );

  const liveGateProgress = useAtomValue(
    typeof silan.workValidationProgress === "function"
      ? silan.workValidationProgress(environmentId, { workId: work.id, kind: "gate" })
      : emptyValidationAtom,
  );
  const liveEvalProgress = useAtomValue(
    typeof silan.workValidationProgress === "function"
      ? silan.workValidationProgress(environmentId, { workId: work.id, kind: "eval" })
      : emptyValidationAtom,
  );

  const startWorkGate = useAtomCommand(silan.startWorkGate, {
    label: "startWorkGate",
    reportFailure: false,
  });
  const runWorkEval = useAtomCommand(silan.runWorkEval, {
    label: "runWorkEval",
    reportFailure: false,
  });
  const getValidationStatus = useStableCallback(
    useAtomCommand(silan.getWorkValidationStatus, {
      label: "getWorkValidationStatus",
      reportFailure: false,
    }),
  );
  const notifyWorkUpdated = useStableCallback((updated: SilanWork) => {
    onWorkUpdated?.(updated);
  });
  const cancelValidation = useAtomCommand(silan.cancelWorkValidation, {
    label: "cancelWorkValidation",
    reportFailure: false,
  });

  const initialConfig = readStoredWorkGateConfig(work.spaceId ?? null, work.mountId ?? null);
  const [vizMode, setVizMode] = useState<"both" | "gate" | "eval">("both");
  const [gateConfigOpen, setGateConfigOpen] = useState(false);
  const [evalConfigOpen, setEvalConfigOpen] = useState(false);
  const [gateProfileId, setGateProfileId] = useState(initialConfig.profileId);
  const [gateTargetsRaw, setGateTargetsRaw] = useState(initialConfig.targetPathsRaw);
  const [evalProfileId, setEvalProfileId] = useState(initialConfig.evalProfileId);
  const [evalCasesRaw, setEvalCasesRaw] = useState(initialConfig.evalCaseIdsRaw);
  const [evalCredentialId, setEvalCredentialId] = useState(
    initialConfig.evalCredentialId || (eligibleCredentials[0]?.id ?? ""),
  );

  const [polledGateProgress, setPolledGateProgress] = useState<{
    readonly phase: string;
    readonly status: "running" | "completed" | "failed" | "cancelled";
    readonly logTail: string;
  } | null>(null);
  const [polledEvalProgress, setPolledEvalProgress] = useState<{
    readonly phase: string;
    readonly status: "running" | "completed" | "failed" | "cancelled";
    readonly logTail: string;
  } | null>(null);
  const [pendingKind, setPendingKind] = useState<"gate" | "eval" | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recovers active gate and eval validation jobs from server when viewing a commit
  useEffect(() => {
    if (
      !gitHandoff.headCommit ||
      typeof silan.getWorkValidationStatus?.permissionAtom !== "function"
    ) {
      return;
    }
    let cancelled = false;
    void Promise.all([
      getValidationStatus({ environmentId, input: { workId: work.id, kind: "gate" } }),
      getValidationStatus({ environmentId, input: { workId: work.id, kind: "eval" } }),
    ]).then(([gateOut, evalOut]) => {
      if (cancelled) return;
      if (AsyncResult.isSuccess(gateOut)) {
        setPolledGateProgress(gateOut.value.progress);
        notifyWorkUpdated(gateOut.value.work);
      }
      if (AsyncResult.isSuccess(evalOut)) {
        setPolledEvalProgress(evalOut.value.progress);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, work.id, gitHandoff.headCommit, getValidationStatus, notifyWorkUpdated]);

  const effectiveGateProgress =
    liveGateProgress ?? (polledGateProgress?.status === "running" ? polledGateProgress : null);
  const effectiveEvalProgress =
    liveEvalProgress ?? (polledEvalProgress?.status === "running" ? polledEvalProgress : null);
  const gateRunning = effectiveGateProgress?.status === "running" || pendingKind === "gate";
  const evalRunning = effectiveEvalProgress?.status === "running" || pendingKind === "eval";

  const activeGateReceipt =
    gateStatus.kind === "passed" || gateStatus.kind === "failed"
      ? gateStatus.receipt
      : gateStatus.kind === "stale"
        ? gateStatus.latestReceipt
        : null;

  const waterfall = deriveGateWaterfallStages({
    receipt:
      gateStatus.kind === "passed" || gateStatus.kind === "failed" ? gateStatus.receipt : null,
    totalDurationMs: null,
    livePhase: effectiveGateProgress?.phase ?? null,
    liveStatus: effectiveGateProgress?.status ?? null,
  });

  const activeEvalReceipt =
    evalStatus.kind === "current"
      ? evalStatus.receipt
      : evalStatus.kind === "stale"
        ? evalStatus.latestReceipt
        : null;

  const handleStartGate = async () => {
    const trimmedProfile = gateProfileId.trim();
    if (!trimmedProfile || !canStartGate || gateRunning || externalBusy) return;
    writeStoredWorkGateConfig(work.spaceId ?? null, work.mountId ?? null, {
      profileId: trimmedProfile,
      targetPathsRaw: gateTargetsRaw,
    });
    setPendingKind("gate");
    setValidationError(null);
    const outcome = await startWorkGate({
      environmentId,
      input: {
        workId: work.id,
        headCommit: gitHandoff.headCommit,
        profileId: trimmedProfile,
        targetPaths: parseGateTargetPaths(gateTargetsRaw),
      },
    });
    setPendingKind(null);
    if (AsyncResult.isFailure(outcome)) {
      const { detail } = extractWorkGitErrorReason(squashAtomCommandFailure(outcome));
      setValidationError(detail ?? gt("Could not start gate profile on this computer."));
      return;
    }
    setPolledGateProgress(outcome.value.progress);
    setGateConfigOpen(false);
    onWorkUpdated?.(outcome.value.work);
  };

  const handleStartEval = async () => {
    const trimmedProfile = evalProfileId.trim();
    const credId = (evalCredentialId || eligibleCredentials[0]?.id || "").trim();
    const caseIds = parseGateTargetPaths(evalCasesRaw);
    if (!trimmedProfile || !credId || caseIds.length === 0 || !canRunEval || evalRunning) {
      setValidationError(gt("Select an eval profile, case ID, and authorized work credential."));
      return;
    }
    writeStoredWorkGateConfig(work.spaceId ?? null, work.mountId ?? null, {
      evalProfileId: trimmedProfile,
      evalCaseIdsRaw: evalCasesRaw,
      evalCredentialId: credId,
    });
    setPendingKind("eval");
    setValidationError(null);
    const outcome = await runWorkEval({
      environmentId,
      input: {
        workId: work.id,
        headCommit: gitHandoff.headCommit,
        profileId: trimmedProfile,
        credentialId: credId as SilanCredentialId,
        caseIds,
      },
    });
    setPendingKind(null);
    if (AsyncResult.isFailure(outcome)) {
      const { detail } = extractWorkGitErrorReason(squashAtomCommandFailure(outcome));
      setValidationError(detail ?? gt("Could not start batch evaluation."));
      return;
    }
    setPolledEvalProgress(outcome.value.progress);
    setEvalConfigOpen(false);
    onWorkUpdated?.(outcome.value.work);
  };

  const handleCancel = async (kind: "gate" | "eval") => {
    if (!canCancelValidation) return;
    const outcome = await cancelValidation({
      environmentId,
      input: { workId: work.id, kind },
    });
    if (AsyncResult.isSuccess(outcome)) {
      if (kind === "gate") setPolledGateProgress(outcome.value.progress);
      else setPolledEvalProgress(outcome.value.progress);
      onWorkUpdated?.(outcome.value.work);
    }
  };

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    pct: ratio * 100,
    label: `${Math.round(waterfall.totalSec * ratio)}s`,
  }));

  return (
    <div id="sec-gate-eval" className="flex flex-col">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="m-0 text-sm font-medium tracking-tight whitespace-nowrap text-foreground">
            <T>Gate & batch evals</T>
          </h2>
          <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
            {gateRunning
              ? gt("Running · {phase}", { phase: effectiveGateProgress?.phase ?? "preparing" })
              : gateStatus.kind === "passed"
                ? gt("6/6 stages passed · {sha}", {
                    sha: shortGitSha(gateStatus.receipt.headCommit),
                  })
                : gateStatus.kind === "failed"
                  ? gt("{passed} passed / 1 failed · exit {code}", {
                      passed: waterfall.passedCount,
                      code: gateStatus.receipt.exitCode,
                    })
                  : gateStatus.kind === "stale"
                    ? gt("Stale receipt ({sha})", {
                        sha: shortGitSha(gateStatus.latestReceipt.headCommit),
                      })
                    : gt("Awaiting gate run")}
          </span>
        </div>

        <div
          role="tablist"
          aria-label={gt("Validation charts view")}
          className="inline-flex h-7 items-center gap-0.5 rounded-lg bg-silan-row p-0.5"
        >
          {(["both", "gate", "eval"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={vizMode === mode}
              onClick={() => setVizMode(mode)}
              className={cn(
                "h-6 cursor-pointer rounded-md px-2 text-2xs whitespace-nowrap transition-colors duration-120 ease-(--silan-ease-out)",
                vizMode === mode
                  ? "bg-background font-medium text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {mode === "both"
                ? gt("Overview", { $context: "silan validation chart filter" })
                : mode === "gate"
                  ? gt("Gate waterfall", { $context: "silan validation chart filter" })
                  : gt("A/B evals", { $context: "silan validation chart filter" })}
            </button>
          ))}
        </div>
      </div>

      {validationError ? (
        <p role="alert" className="mb-3 text-xs text-destructive-foreground">
          {validationError}
        </p>
      ) : null}

      {vizMode !== "eval" ? (
        <div data-testid="silan-gate-waterfall">
          {!isMerged && canStartGate ? (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span data-silan-mono="">{gateProfileId}</span>
                <InlineButton tone="muted" onClick={() => setGateConfigOpen((prev) => !prev)}>
                  {gateConfigOpen ? <T>Hide profile</T> : <T>Profile & targets</T>}
                </InlineButton>
              </div>
              <div className="flex items-center gap-2">
                {gateRunning && canCancelValidation ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => void handleCancel("gate")}
                  >
                    <T>Cancel gate</T>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={externalBusy || gateRunning}
                    onClick={() => void handleStartGate()}
                  >
                    <PlayIcon aria-hidden="true" className="size-3" />
                    <span>
                      {gateStatus.kind === "stale" || gateStatus.kind === "failed"
                        ? gt("Re-run gate")
                        : gt("Run gate")}
                    </span>
                  </Button>
                )}
              </div>
            </div>
          ) : null}

          {gateConfigOpen && !isMerged ? (
            <div className="mb-3.5 grid grid-cols-1 gap-2 rounded-lg border border-border/70 bg-silan-mist p-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-2xs text-muted-foreground">
                  <T>Gate profile ID</T>
                </label>
                <Input
                  size="sm"
                  value={gateProfileId}
                  onChange={(e) => setGateProfileId(e.target.value)}
                  placeholder="explicit-gate"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-2xs text-muted-foreground">
                  <T>Target test paths (optional)</T>
                </label>
                <Input
                  size="sm"
                  value={gateTargetsRaw}
                  onChange={(e) => setGateTargetsRaw(e.target.value)}
                  placeholder="apps/web/src/example.logic.test.ts"
                />
              </div>
            </div>
          ) : null}

          <div className="mb-1.5 grid grid-cols-[108px_1fr_64px] items-center text-2xs text-muted-foreground/80">
            <span className="whitespace-nowrap">
              <T>Stage</T>
            </span>
            <div className="relative h-4 tabular-nums">
              {ticks.map((tick, idx) => (
                <span
                  key={tick.pct}
                  style={{ left: `${tick.pct}%` }}
                  className={cn(
                    "absolute top-0 whitespace-nowrap",
                    idx === 0
                      ? "translate-x-0"
                      : idx === ticks.length - 1
                        ? "-translate-x-full"
                        : "-translate-x-1/2",
                  )}
                >
                  {tick.label}
                </span>
              ))}
            </div>
            <span className="text-end whitespace-nowrap">
              <T>Elapsed</T>
            </span>
          </div>

          <div className="flex flex-col gap-2.5">
            {waterfall.rows.map((row) => {
              const isFail = row.state === "failed";
              return (
                <div
                  key={row.id}
                  data-waterfall-stage={row.id}
                  data-fail={isFail ? "true" : "false"}
                  className="grid grid-cols-[108px_1fr_64px] items-center"
                >
                  <span
                    className={cn(
                      "pe-2.5 text-xs whitespace-nowrap",
                      isFail ? "font-medium text-destructive-foreground" : "text-foreground",
                    )}
                  >
                    {renderWaterfallStageName(row.id, gt)}
                  </span>
                  <div className="relative flex h-[18px] items-center">
                    {[0, 25, 50, 75, 100].map((pct) => (
                      <span
                        key={pct}
                        aria-hidden="true"
                        style={{ left: `${pct}%` }}
                        className="pointer-events-none absolute -top-1.5 -bottom-1.5 w-0 border-s border-dashed border-border/65"
                      />
                    ))}
                    <div className="h-px w-full bg-border/45" />
                    {row.widthPct > 0 ? (
                      <div
                        style={{ left: `${row.leftPct}%`, width: `${row.widthPct}%` }}
                        className={cn(
                          "absolute h-1.5 rounded-full transition-[width,left] duration-200 ease-(--silan-ease-out)",
                          isFail
                            ? "bg-silan-danger"
                            : row.state === "running"
                              ? "bg-foreground"
                              : "bg-foreground/72",
                        )}
                      />
                    ) : null}
                  </div>
                  <span
                    data-silan-mono=""
                    className={cn(
                      "ps-2 text-end text-xs whitespace-nowrap tabular-nums",
                      isFail ? "font-medium text-destructive-foreground" : "text-muted-foreground",
                    )}
                  >
                    {row.state === "running"
                      ? "…"
                      : row.durationSec !== null
                        ? isFail
                          ? `${row.durationSec.toFixed(1)}s ×`
                          : `${row.durationSec.toFixed(1)}s`
                        : "-"}
                  </span>
                </div>
              );
            })}
          </div>

          {gateStatus.kind === "failed" ||
          (effectiveGateProgress && effectiveGateProgress.logTail.trim().length > 0) ? (
            <div
              data-testid="silan-gate-diagnostic-box"
              className="mt-3.5 rounded-lg border border-border/75 bg-silan-mist p-3"
            >
              <pre
                data-silan-mono=""
                className="max-h-36 overflow-auto text-2xs leading-relaxed text-muted-foreground whitespace-pre [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {effectiveGateProgress?.logTail.trim() ||
                  (gateStatus.kind === "failed" ? gateStatus.receipt.summary : "")}
              </pre>
              {gateStatus.kind === "failed" && !isMerged ? (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5">
                  <span className="text-xs text-muted-foreground">
                    {gt("Failed on commit {sha} (exit {code})", {
                      sha: shortGitSha(gateStatus.receipt.headCommit),
                      code: gateStatus.receipt.exitCode,
                    })}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={externalBusy || gateRunning}
                    onClick={() =>
                      onRequestRework({
                        instructions: formatGateFailureReworkInstructions(gateStatus.receipt),
                        gateReceiptId: `${gateStatus.receipt.kind}:${shortGitSha(gateStatus.receipt.headCommit)}`,
                      })
                    }
                  >
                    <T>Send back to branch with failure</T>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : activeGateReceipt && gateStatus.kind === "stale" ? (
            <p className="mt-2.5 text-xs text-silan-ochre-foreground">
              {gt("Previous gate receipt belongs to {sha}. Re-run gate on {head}.", {
                sha: shortGitSha(activeGateReceipt.headCommit),
                head: shortGitSha(gitHandoff.headCommit),
              })}
            </p>
          ) : null}
        </div>
      ) : null}

      {vizMode === "both" ? <div className="my-6 h-px bg-border/70" /> : null}

      {vizMode !== "gate" ? (
        <WorkEvalComparisonSection
          evalStatus={evalStatus}
          activeEvalReceipt={activeEvalReceipt}
          isMerged={isMerged}
          canRunEval={canRunEval}
          canCancelValidation={canCancelValidation}
          evalRunning={evalRunning}
          evalPhase={effectiveEvalProgress?.phase ?? null}
          evalConfigOpen={evalConfigOpen}
          onToggleEvalConfig={() => setEvalConfigOpen((prev) => !prev)}
          evalProfileId={evalProfileId}
          onChangeEvalProfileId={setEvalProfileId}
          evalCasesRaw={evalCasesRaw}
          onChangeEvalCasesRaw={setEvalCasesRaw}
          evalCredentialId={evalCredentialId}
          onChangeEvalCredentialId={setEvalCredentialId}
          eligibleCredentials={eligibleCredentials}
          externalBusy={externalBusy}
          onStartEval={() => void handleStartEval()}
          onCancelEval={() => void handleCancel("eval")}
        />
      ) : null}
    </div>
  );
}
