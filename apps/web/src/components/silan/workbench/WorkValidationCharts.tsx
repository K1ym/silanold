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
import { SilanProportionalStrip } from "../viz";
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

  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);

  const flameSegments = waterfall.rows.map((row, idx) => ({
    id: row.id,
    label: renderWaterfallStageName(row.id, gt),
    shortLabel: renderWaterfallStageName(row.id, gt),
    weight: Math.max(row.durationSec ?? 1.2, 1.0),
    meta:
      row.state === "running"
        ? "…"
        : row.durationSec !== null
          ? row.state === "failed"
            ? `${row.durationSec.toFixed(1)}s ×`
            : `${row.durationSec.toFixed(1)}s`
          : undefined,
    tone:
      row.state === "failed"
        ? ("danger" as const)
        : row.state === "running"
          ? ("cobalt" as const)
          : idx % 2 === 0
            ? ("subtle" as const)
            : ("neutral" as const),
  }));

  const defaultStageId =
    waterfall.rows.find((row) => row.state === "failed")?.id ??
    waterfall.rows.find((row) => row.state === "running")?.id ??
    waterfall.rows[waterfall.rows.length - 1]?.id ??
    null;
  const activeStageId = selectedStageId ?? defaultStageId;

  return (
    <div id="sec-gate-eval" className="flex flex-col">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="m-0 text-sm font-medium tracking-tight whitespace-nowrap text-foreground">
            <T>Automated checks & comparison</T>
          </h2>
          <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
            {gateRunning
              ? gt("Checking · {phase}", { phase: effectiveGateProgress?.phase ?? "preparing" })
              : gateStatus.kind === "passed"
                ? gt("All 6 checks passed · {sha}", {
                    sha: shortGitSha(gateStatus.receipt.headCommit),
                  })
                : gateStatus.kind === "failed"
                  ? gt("{passed} passed · 1 failed", {
                      passed: waterfall.passedCount,
                    })
                  : gateStatus.kind === "stale"
                    ? gt("Needs re-check ({sha})", {
                        sha: shortGitSha(gateStatus.latestReceipt.headCommit),
                      })
                    : gt("Not checked yet")}
          </span>
        </div>

        <div
          role="tablist"
          aria-label={gt("Check results view")}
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
                  ? gt("Auto checks", { $context: "silan validation chart filter" })
                  : gt("Compare with main", { $context: "silan validation chart filter" })}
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

          {activeGateReceipt?.kind === "git-cleanliness" && gateStatus.kind === "passed" ? (
            <p className="text-xs text-muted-foreground">
              {gt("Git checks passed · No tests ran")}
            </p>
          ) : (
            <SilanProportionalStrip
              segments={flameSegments}
              selectedId={activeStageId}
              onSelect={(id) => setSelectedStageId(id)}
              height="tall"
              showLegendTicks
              ariaLabel={gt("Time share across automated check stages")}
            />
          )}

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
