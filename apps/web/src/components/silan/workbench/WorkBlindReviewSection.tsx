import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  ProviderInstanceId,
  type EnvironmentId,
  type ServerSettings,
  type SilanReasoningEffort,
} from "@t3tools/contracts";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanWork, SilanWorkGitHandoff } from "@t3tools/contracts/silan/work";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { randomUUID } from "../../../lib/utils";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button, InlineButton } from "../../ui/button";
import { Input } from "../../ui/input";
import { extractWorkGitErrorReason, shortGitSha } from "../SilanWorkGitHandoffPanel.logic";
import { WorkBlindReviewReceiptView } from "./WorkBlindReviewReceiptView";
import {
  discoverBlindReviewCandidateSeats,
  SILAN_MODEL_INSTANCE_ID,
  type BlindReviewSeatDraft,
  type WorkBlindReviewStatus,
} from "./workValidation.logic";

const noPermissionAtom = Atom.make(false);
const emptyValidationAtom = Atom.make(undefined);
const EFFORT_OPTIONS: ReadonlyArray<SilanReasoningEffort> = ["low", "medium", "high", "xhigh"];

export function WorkBlindReviewSection({
  environmentId,
  work,
  gitHandoff,
  blindReviewStatus,
  settings,
  keyboardShortcutsActive,
  externalBusy,
  onWorkUpdated,
  onJumpToDiff,
  onRequestRework,
}: {
  readonly environmentId: EnvironmentId;
  readonly work: SilanWork;
  readonly gitHandoff: SilanWorkGitHandoff | undefined;
  readonly blindReviewStatus: WorkBlindReviewStatus;
  readonly settings: Pick<
    ServerSettings,
    "silanModel" | "textGenerators" | "textGenerationModelSelection"
  > | null;
  readonly keyboardShortcutsActive: boolean;
  readonly externalBusy: boolean;
  readonly onWorkUpdated?: ((updated: SilanWork) => void) | undefined;
  readonly onJumpToDiff: (filePath: string, line?: number) => void;
  readonly onRequestRework: (options: {
    readonly instructions: string;
    readonly blindReviewId?: string;
  }) => void;
}) {
  const gt = useGT();
  const canStartReview = useAtomValue(
    typeof silan.startWorkBlindReview?.permissionAtom === "function"
      ? silan.startWorkBlindReview.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canDecideReview = useAtomValue(
    typeof silan.decideWorkBlindReview?.permissionAtom === "function"
      ? silan.decideWorkBlindReview.permissionAtom(environmentId)
      : noPermissionAtom,
  );
  const canCancelValidation = useAtomValue(
    typeof silan.cancelWorkValidation?.permissionAtom === "function"
      ? silan.cancelWorkValidation.permissionAtom(environmentId)
      : noPermissionAtom,
  );

  const liveProgress = useAtomValue(
    typeof silan.workValidationProgress === "function"
      ? silan.workValidationProgress(environmentId, { workId: work.id, kind: "blindReview" })
      : emptyValidationAtom,
  );

  const startBlindReview = useAtomCommand(silan.startWorkBlindReview, {
    label: "startWorkBlindReview",
    reportFailure: false,
  });
  const decideBlindReview = useAtomCommand(silan.decideWorkBlindReview, {
    label: "decideWorkBlindReview",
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

  const candidateSeats = discoverBlindReviewCandidateSeats(settings);
  const [seats, setSeats] = useState<ReadonlyArray<BlindReviewSeatDraft>>(() =>
    candidateSeats.slice(0, 2),
  );
  const [configOpen, setConfigOpen] = useState(false);
  const [polledProgress, setPolledProgress] = useState<{
    readonly phase: string;
    readonly status: "running" | "completed" | "failed" | "cancelled";
    readonly logTail: string;
  } | null>(null);
  const [pendingOp, setPendingOp] = useState<"start" | "decide" | "cancel" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveProgress =
    liveProgress ?? (polledProgress?.status === "running" ? polledProgress : null);
  const reviewRunning = effectiveProgress?.status === "running" || pendingOp === "start";
  const currentHeadCommit = gitHandoff?.headCommit ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recovers any in-flight server blind-review validation status when inspecting a work item
  useEffect(() => {
    if (!currentHeadCommit || typeof silan.getWorkValidationStatus?.permissionAtom !== "function") {
      return;
    }
    let cancelled = false;
    void getValidationStatus({
      environmentId,
      input: { workId: work.id, kind: "blindReview" },
    }).then((outcome) => {
      if (cancelled || !AsyncResult.isSuccess(outcome)) return;
      setPolledProgress(outcome.value.progress);
      notifyWorkUpdated(outcome.value.work);
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, work.id, currentHeadCommit, getValidationStatus, notifyWorkUpdated]);

  const activeReceipt =
    blindReviewStatus.kind === "approved" ||
    blindReviewStatus.kind === "needsDecision" ||
    blindReviewStatus.kind === "changesRequested"
      ? blindReviewStatus.receipt
      : blindReviewStatus.kind === "stale"
        ? blindReviewStatus.latestReceipt
        : null;

  const handleChooseOption = useEffectEvent(async (optionId: string) => {
    if (
      !activeReceipt ||
      !work.delegation ||
      !canDecideReview ||
      pendingOp !== null ||
      externalBusy
    ) {
      return;
    }
    if (activeReceipt.ownerDecision === optionId) return;
    setPendingOp("decide");
    setErrorMessage(null);
    const outcome = await decideBlindReview({
      environmentId,
      input: {
        conversationId: work.conversationId,
        workId: work.id,
        expectedRevision: work.revision,
        commandId: SilanCommandId.make(randomUUID()),
        attempt: work.delegation.attempt,
        headCommit: activeReceipt.headCommit,
        reviewId: activeReceipt.reviewId,
        decision: { kind: "choose", optionId },
      },
    });
    setPendingOp(null);
    if (AsyncResult.isFailure(outcome)) {
      const { detail } = extractWorkGitErrorReason(squashAtomCommandFailure(outcome));
      setErrorMessage(detail ?? gt("Could not record blind review decision. Try again."));
      return;
    }
    onWorkUpdated?.(outcome.value);
  });

  const onRouteDigitKey = useEffectEvent((event: KeyboardEvent) => {
    if (!keyboardShortcutsActive || !activeReceipt) return;
    if (activeReceipt.ownerDecisionOptions.length < 2) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    ) {
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "1" && activeReceipt.ownerDecisionOptions[0]) {
      event.preventDefault();
      void handleChooseOption(activeReceipt.ownerDecisionOptions[0].id);
    } else if (event.key === "2" && activeReceipt.ownerDecisionOptions[1]) {
      event.preventDefault();
      void handleChooseOption(activeReceipt.ownerDecisionOptions[1].id);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds 1/2 route selection shortcut while the Review tab is active
  useEffect(() => {
    if (!keyboardShortcutsActive || !activeReceipt || activeReceipt.ownerDecisionOptions.length < 2)
      return;
    window.addEventListener("keydown", onRouteDigitKey);
    return () => window.removeEventListener("keydown", onRouteDigitKey);
  }, [keyboardShortcutsActive, activeReceipt]);

  const handleStartReview = async () => {
    if (!gitHandoff || !canStartReview || pendingOp !== null || externalBusy) return;
    const validSeats = seats
      .map((seat, idx) => ({
        seatId: `seat-${idx + 1}`,
        instanceId: seat.instanceId,
        model: seat.model.trim(),
        ...(seat.reasoningEffort ? { reasoningEffort: seat.reasoningEffort } : {}),
      }))
      .filter((seat) => seat.model.length > 0);
    const uniqueModels = new Set(validSeats.map((s) => JSON.stringify([s.instanceId, s.model])));
    if (validSeats.length < 2 || uniqueModels.size !== validSeats.length) {
      setErrorMessage(gt("Select 2 to 4 distinct reviewer models before starting blind review."));
      return;
    }
    setPendingOp("start");
    setErrorMessage(null);
    const outcome = await startBlindReview({
      environmentId,
      input: {
        workId: work.id,
        headCommit: gitHandoff.headCommit,
        seats: validSeats,
      },
    });
    setPendingOp(null);
    if (AsyncResult.isFailure(outcome)) {
      const { detail } = extractWorkGitErrorReason(squashAtomCommandFailure(outcome));
      setErrorMessage(detail ?? gt("Could not start blind review. Check configured model keys."));
      return;
    }
    setPolledProgress(outcome.value.progress);
    setConfigOpen(false);
    onWorkUpdated?.(outcome.value.work);
  };

  const handleCancelReview = async () => {
    if (!canCancelValidation || pendingOp !== null) return;
    setPendingOp("cancel");
    const outcome = await cancelValidation({
      environmentId,
      input: { workId: work.id, kind: "blindReview" },
    });
    setPendingOp(null);
    if (AsyncResult.isSuccess(outcome)) {
      setPolledProgress(outcome.value.progress);
      onWorkUpdated?.(outcome.value.work);
    }
  };

  const addSeat = () => {
    if (seats.length >= 4) return;
    const unused = candidateSeats.find(
      (cand) => !seats.some((s) => s.instanceId === cand.instanceId && s.model === cand.model),
    );
    const nextIdx = seats.length + 1;
    setSeats([
      ...seats,
      unused
        ? { ...unused, seatId: `seat-${nextIdx}` }
        : {
            seatId: `seat-${nextIdx}`,
            instanceId: seats[0]?.instanceId ?? SILAN_MODEL_INSTANCE_ID,
            model: "",
            reasoningEffort: "high",
          },
    ]);
  };

  const updateSeat = (index: number, patch: Partial<BlindReviewSeatDraft>) => {
    setSeats(seats.map((seat, idx) => (idx === index ? { ...seat, ...patch } : seat)));
  };

  const removeSeat = (index: number) => {
    if (seats.length <= 2) return;
    setSeats(seats.filter((_, idx) => idx !== index));
  };

  const showConfigurator = configOpen || (!activeReceipt && !reviewRunning);

  return (
    <div id="sec-blind-review" className="flex flex-col">
      <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="m-0 text-sm font-medium tracking-tight whitespace-nowrap text-foreground">
            <T>Sealed blind review</T>
          </h2>
          {activeReceipt ? (
            <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {activeReceipt.round2.map((s) => s.selection.model).join(" × ")}
              {blindReviewStatus.kind === "stale"
                ? ` · ${gt("Stale ({sha})", { sha: shortGitSha(activeReceipt.headCommit) })}`
                : ""}
            </span>
          ) : null}
        </div>

        {gitHandoff && !work.delegation?.result?.mergeReceipt && canStartReview ? (
          <div className="flex items-center gap-2">
            {reviewRunning ? (
              canCancelValidation ? (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  disabled={pendingOp === "cancel"}
                  onClick={() => void handleCancelReview()}
                >
                  <T>Cancel review</T>
                </Button>
              ) : null
            ) : activeReceipt ? (
              <InlineButton tone="muted" onClick={() => setConfigOpen((prev) => !prev)}>
                {configOpen ? <T>Close seats</T> : <T>Configure & re-run</T>}
              </InlineButton>
            ) : null}
          </div>
        ) : null}
      </div>

      {reviewRunning ? (
        <div
          data-testid="silan-blind-review-running"
          className="mb-3 rounded-lg border border-border/70 bg-silan-mist px-3.5 py-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <span aria-hidden="true" data-silan-spin-ring="" />
              <span>
                <T>Running two-round sealed blind review…</T>
              </span>
            </div>
            <span data-silan-mono="" className="text-muted-foreground">
              {effectiveProgress?.phase ?? "preparing"}
            </span>
          </div>
          {effectiveProgress?.logTail ? (
            <pre
              data-silan-mono=""
              className="mt-2 max-h-24 overflow-auto text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap"
            >
              {effectiveProgress.logTail}
            </pre>
          ) : null}
        </div>
      ) : null}

      {showConfigurator && gitHandoff && !work.delegation?.result?.mergeReceipt ? (
        <div
          data-testid="silan-blind-review-config"
          className="mb-4 rounded-lg border border-border/70 bg-silan-mist p-3.5 text-xs"
        >
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              <T>Select 2–4 distinct reviewer seats</T>
            </span>
            {seats.length < 4 ? (
              <InlineButton tone="muted" onClick={addSeat}>
                <PlusIcon aria-hidden="true" className="size-3" />
                <span>
                  <T>Add seat</T>
                </span>
              </InlineButton>
            ) : null}
          </div>
          <div className="flex flex-col gap-2">
            {seats.map((seat, idx) => (
              <div key={seat.seatId} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <div className="sm:col-span-4">
                  <select
                    aria-label={gt("Reviewer connection {index}", { index: idx + 1 })}
                    value={seat.instanceId}
                    onChange={(e) =>
                      updateSeat(idx, { instanceId: ProviderInstanceId.make(e.target.value) })
                    }
                    className="h-7 w-full rounded-md border border-border/80 bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <option value={SILAN_MODEL_INSTANCE_ID}>{gt("Silan Model")}</option>
                    {Object.entries(settings?.textGenerators ?? {}).map(([id, gen]) =>
                      gen && gen.enabled ? (
                        <option key={id} value={id}>
                          {gen.label ?? id}
                        </option>
                      ) : null,
                    )}
                  </select>
                </div>
                <div className="sm:col-span-5">
                  <Input
                    size="sm"
                    aria-label={gt("Reviewer model {index}", { index: idx + 1 })}
                    value={seat.model}
                    placeholder="gpt-5.4 / claude-sonnet-4-6"
                    onChange={(e) => updateSeat(idx, { model: e.target.value })}
                  />
                </div>
                <div className="flex items-center gap-1.5 sm:col-span-3">
                  <select
                    aria-label={gt("Reasoning effort {index}", { index: idx + 1 })}
                    value={seat.reasoningEffort ?? "high"}
                    onChange={(e) =>
                      updateSeat(idx, { reasoningEffort: e.target.value as SilanReasoningEffort })
                    }
                    className="h-7 min-w-0 flex-1 rounded-md border border-border/80 bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {EFFORT_OPTIONS.map((eff) => (
                      <option key={eff} value={eff}>
                        {eff}
                      </option>
                    ))}
                  </select>
                  {seats.length > 2 ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt("Remove seat")}
                      onClick={() => removeSeat(idx)}
                    >
                      <XIcon className="size-3" />
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              data-silan-ink-btn="sm"
              disabled={!canStartReview || externalBusy || pendingOp !== null}
              onClick={() => void handleStartReview()}
            >
              <T>Start blind review</T>
            </button>
          </div>
        </div>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="mb-3 text-xs text-destructive-foreground">
          {errorMessage}
        </p>
      ) : null}

      {activeReceipt ? (
        <WorkBlindReviewReceiptView
          receipt={activeReceipt}
          canDecideReview={canDecideReview}
          busy={externalBusy || pendingOp !== null}
          onChooseOption={(optionId) => void handleChooseOption(optionId)}
          onJumpToDiff={onJumpToDiff}
          onRequestRework={onRequestRework}
        />
      ) : !reviewRunning && !showConfigurator ? (
        <p className="text-xs text-muted-foreground">
          <T>No blind review receipt recorded for this commit yet.</T>
        </p>
      ) : null}
    </div>
  );
}
