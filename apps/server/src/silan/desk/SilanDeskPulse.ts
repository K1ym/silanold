import { ControlledOutlet } from "@silan/drivers";
import type { SilanMind } from "@silan/mind";
import * as Effect from "effect/Effect";

import {
  buildSlipCanonicalPayload,
  ensureProjectionSlipsHydrated,
  mapRuntimeErr,
  stagePulseSlipEntry,
  type SilanDeskRuntimeBundle,
} from "./SilanDeskRuntime.ts";
import {
  ensureSeededAndLoadProjection,
  mapMindErr,
  writeProjection,
  type PersistedDeskWorldFacts,
  type PersistedPulseSlipEntry,
} from "./SilanDeskStorage.ts";
import {
  SilanDeskValidationError,
  type SilanDeskError,
  type SilanDeskPulseRequest,
  type SilanDeskPulseResult,
} from "./SilanDeskTypes.ts";

function buildRefreshedStaleNote(worldFacts: PersistedDeskWorldFacts): string {
  if (worldFacts.secondInstallmentPaid) {
    return "王经理好，二期款 ¥18,000 财务刚确认已到账核销；另外新增内容属原合同外增项，按第 4 条报价 ¥3,200，您确认后我这边就开始写。";
  }
  return "检测到等待期间底层收款台账或合同依据已更新，原逾期催款草稿已停发；请按最新入库回执复核金额后再外发。";
}

export const applyDeskPulseAction = Effect.fn("SilanDeskPulse.applyAction")(function* (
  runtime: SilanDeskRuntimeBundle,
  mind: SilanMind["Service"],
  input: SilanDeskPulseRequest,
  nowMs: number,
): Effect.fn.Return<SilanDeskPulseResult, SilanDeskError> {
  const slipId = input.slipId.trim();
  if (slipId.length === 0) {
    return yield* new SilanDeskValidationError({ field: "slipId" });
  }
  if (input.action === "tone" && input.tone === undefined) {
    return yield* new SilanDeskValidationError({ field: "tone" });
  }

  const loaded = yield* ensureSeededAndLoadProjection(mind, nowMs);
  let projection = yield* ensureProjectionSlipsHydrated(runtime, mind, loaded, nowMs);

  let slipEntry = projection.pulseSlipsById[slipId];
  if (slipEntry === undefined) {
    const topicId = input.topicId?.trim() || projection.activeTopicId;
    const adHoc: PersistedPulseSlipEntry = {
      slipId,
      topicId,
      target: "王经理",
      draftTitle: "待外发沟通话术",
      calmDraft: "按合同第 4 条确认范围外增项与节点款项进度。",
      softDraft: "按合同第 4 条温和确认增项与节点款项进度。",
      tone: input.tone ?? "calm",
      baselineWorldDigest: null,
      watchedSourceIds: ["seed-src-annual-contract"],
      authorizedAmount: 18_000,
      authorizedScope: "second_installment_and_addon",
      status: "staged",
      committedAtMs: null,
    };
    slipEntry = yield* stagePulseSlipEntry(runtime, adHoc, nowMs);
    projection = {
      ...projection,
      pulseSlipsById: { ...projection.pulseSlipsById, [slipId]: slipEntry },
    };
    runtime.syncWorldProjection(projection);
  }

  const currentBaseline = yield* mapRuntimeErr("captureWorldBaseline")(
    runtime.evolutionGate.captureWorldBaseline({
      watchedSourceIds: slipEntry.watchedSourceIds,
    }),
  );

  if (input.action === "tone") {
    const nextTone = input.tone!;
    const updatedSlip: PersistedPulseSlipEntry = { ...slipEntry, tone: nextTone };
    yield* writeProjection(
      mind,
      {
        ...projection,
        pulseSlipsById: { ...projection.pulseSlipsById, [slipId]: updatedSlip },
        lastActiveAtMs: nowMs,
      },
      nowMs,
    );
    return {
      ok: true,
      status: "tone_updated",
      slipId,
      tone: nextTone,
      worldDigest: currentBaseline.worldDigest,
    };
  }

  const canonicalPayload = buildSlipCanonicalPayload(slipEntry);
  const actionKey = ControlledOutlet.computeActionKey({
    channel: "desk_pulse_slip",
    target: slipEntry.target,
    payload: canonicalPayload,
  });

  if (input.action === "undo") {
    runtime.resetCommittedOutletAction(actionKey, nowMs);
    yield* mapMindErr("recordPulseUndoAmbient")(
      mind.recordAmbientEvent({
        kind: "stated_override",
        matterId: slipEntry.topicId,
        detailText: `pulse_undo:${slipId}`,
        atMs: nowMs,
      }),
    );
    const undoneSlip: PersistedPulseSlipEntry = {
      ...slipEntry,
      status: "undone",
      committedAtMs: null,
    };
    yield* writeProjection(
      mind,
      {
        ...projection,
        pulseSlipsById: { ...projection.pulseSlipsById, [slipId]: undoneSlip },
        lastActiveAtMs: nowMs,
      },
      nowMs,
    );
    return {
      ok: true,
      status: "undone",
      slipId,
      worldDigest: currentBaseline.worldDigest,
    };
  }

  const effectiveTone = input.tone ?? slipEntry.tone;
  const expectedDigest = input.expectedWorldDigest?.trim();
  const expectedMismatch =
    expectedDigest !== undefined &&
    expectedDigest.length > 0 &&
    expectedDigest !== currentBaseline.worldDigest;

  const stagedInMem = runtime.evolutionGate.inspectStagedOutlet(slipId);
  const persistedBaseline = slipEntry.baselineWorldDigest ?? currentBaseline.worldDigest;
  const postRestartDrift =
    stagedInMem !== undefined &&
    stagedInMem.baseline.worldDigest !== persistedBaseline &&
    persistedBaseline !== currentBaseline.worldDigest;

  if (expectedMismatch || postRestartDrift) {
    const staleReasons = expectedMismatch
      ? ["expected_world_digest_mismatch"]
      : ["persisted_world_baseline_changed"];
    const haltedSlip: PersistedPulseSlipEntry = { ...slipEntry, status: "stale_world" };
    yield* writeProjection(
      mind,
      {
        ...projection,
        pulseSlipsById: { ...projection.pulseSlipsById, [slipId]: haltedSlip },
        lastActiveAtMs: nowMs,
      },
      nowMs,
    );
    return {
      ok: false,
      status: "stale_world",
      slipId,
      reason: `CD-12 实时对账拦停：挂起期间客观世界状态已变更（${staleReasons.join(", ")}），已阻止旧催款话术盲放。`,
      refreshedNote: buildRefreshedStaleNote(projection.worldFacts),
      stagedWorldDigest: expectedMismatch ? expectedDigest : persistedBaseline,
      currentWorldDigest: currentBaseline.worldDigest,
      staleReasons,
    };
  }

  const releaseRes = yield* mapRuntimeErr("releaseOutletAction")(
    runtime.evolutionGate.releaseOutletAction({
      stagedId: slipId,
      send: () => Effect.succeed({ slipId, tone: effectiveTone, sentAtMs: nowMs }),
    }),
  );

  if (releaseRes.status === "halted_stale_world") {
    const haltedSlip: PersistedPulseSlipEntry = { ...slipEntry, status: "stale_world" };
    yield* writeProjection(
      mind,
      {
        ...projection,
        pulseSlipsById: { ...projection.pulseSlipsById, [slipId]: haltedSlip },
        lastActiveAtMs: nowMs,
      },
      nowMs,
    );
    yield* runtime.evolutionGate
      .recordCapabilityOutcome({
        model: projection.selectedModel,
        harness: "silan-desk",
        action: "constraint_adherence",
        turnNumber: Math.max(1, projection.turnCounter),
        signal: "prediction_due_reconcile",
        succeeded: true,
        atMs: nowMs,
      })
      .pipe(Effect.ignore);

    return {
      ok: false,
      status: "stale_world",
      slipId,
      reason: releaseRes.freshWorldSummary,
      refreshedNote: buildRefreshedStaleNote(projection.worldFacts),
      stagedWorldDigest: releaseRes.stagedWorldDigest,
      currentWorldDigest: releaseRes.currentWorldDigest,
      staleReasons: releaseRes.staleReasons,
    };
  }

  const outletOutcome = releaseRes.outletOutcome;
  if (outletOutcome.status !== "committed" && outletOutcome.status !== "already_committed") {
    const driftReasons =
      outletOutcome.status === "paused_objective_drift"
        ? [`objective_drift:${outletOutcome.driftedFields.join("+")}`]
        : [outletOutcome.status];
    return {
      ok: false,
      status: "stale_world",
      slipId,
      reason: `CD-12 出口门禁暂缓放行（${driftReasons.join(", ")}），请复核最新客观金额与分寸。`,
      refreshedNote: buildRefreshedStaleNote(projection.worldFacts),
      stagedWorldDigest: persistedBaseline,
      currentWorldDigest: releaseRes.worldDigest,
      staleReasons: driftReasons,
    };
  }

  const committedSlip: PersistedPulseSlipEntry = {
    ...slipEntry,
    tone: effectiveTone,
    status: "committed",
    committedAtMs: slipEntry.committedAtMs ?? nowMs,
  };
  yield* writeProjection(
    mind,
    {
      ...projection,
      pulseSlipsById: { ...projection.pulseSlipsById, [slipId]: committedSlip },
      lastActiveAtMs: nowMs,
    },
    nowMs,
  );
  yield* runtime.evolutionGate
    .recordCapabilityOutcome({
      model: projection.selectedModel,
      harness: "silan-desk",
      action: "constraint_adherence",
      turnNumber: Math.max(1, projection.turnCounter),
      signal: "user_adopted",
      succeeded: true,
      atMs: nowMs,
    })
    .pipe(Effect.ignore);

  return {
    ok: true,
    status: "committed",
    slipId,
    worldDigest: releaseRes.worldDigest,
    idempotent: outletOutcome.status === "already_committed",
    actionKey: outletOutcome.actionKey,
  };
});
