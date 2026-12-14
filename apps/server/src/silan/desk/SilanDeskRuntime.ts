import { ControlledOutlet } from "@silan/drivers";
import type { SilanMind } from "@silan/mind";
import {
  createEvolutionAndOutletGate,
  type EvolutionAndOutletGate,
} from "@silan/runtime/EvolutionAndOutletGate";
import { createHalfStepEngine, type HalfStepEngine } from "@silan/runtime/HalfStepEngine";
import type { HalfStepOutcome, HalfStepTriggerKind } from "@silan/runtime/HalfStepGuards";
import type { LiveWorldFacts } from "@silan/runtime/RuntimeTypes";
import * as Effect from "effect/Effect";

import {
  DEFAULT_DESK_WORLD_FACTS,
  writeProjection,
  type PersistedDeskProjection,
  type PersistedDeskWorldFacts,
  type PersistedPulseSlipEntry,
} from "./SilanDeskStorage.ts";
import { SilanDeskPersistenceError, type SilanDeskHalfStepGuardSummary } from "./SilanDeskTypes.ts";
import type { SilanHalfStepMarginNote } from "./silanStreamBridge.ts";

const NON_ARRIVAL_GUARD_RE =
  /(?:还没|尚未|未到账|未入账|没到账|没入账|未打款|没打款|未付|没付|是不是该到|到没到|到了吗|到账了吗)/iu;
const PAYMENT_SUBJECT_RE = /(?:二期款|第二笔款|首款|尾款|款项|账款|货款|回款|转账|打款|汇款)/iu;
const ARRIVAL_CONFIRMED_RE =
  /(?:已到账|已入账|刚到账|刚入账|已经到账|已经入账|到账了|入账了|查到.*(?:到账|入账)|确认.*(?:到账|入账)|已核销|已付清|已结清|打过来了|转过来了|收到.*回执|银行回单)/iu;

export function detectPaymentReceiptFactUpdate(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (trimmed.length === 0 || NON_ARRIVAL_GUARD_RE.test(trimmed)) return false;
  if (PAYMENT_SUBJECT_RE.test(trimmed) && ARRIVAL_CONFIRMED_RE.test(trimmed)) return true;
  return /(?:二期|第二笔).*(?:已到|刚到|入账|到账|结清|核销)/iu.test(trimmed);
}

export const mapRuntimeErr =
  (operation: string) =>
  <A, E>(eff: Effect.Effect<A, E>): Effect.Effect<A, SilanDeskPersistenceError> =>
    eff.pipe(Effect.mapError((cause) => new SilanDeskPersistenceError({ operation, cause })));

export interface SilanDeskRuntimeBundle {
  readonly evolutionGate: EvolutionAndOutletGate;
  readonly halfStepEngine: HalfStepEngine;
  readonly syncWorldProjection: (projection: PersistedDeskProjection) => void;
  readonly resetCommittedOutletAction: (actionKey: string, nowMs: number) => void;
}

export function buildSlipCanonicalPayload(entry: {
  readonly slipId: string;
  readonly topicId: string;
  readonly target: string;
}): Readonly<Record<string, unknown>> {
  return {
    slipId: entry.slipId,
    topicId: entry.topicId,
    target: entry.target,
  };
}

export const makeDeskRuntimeBundle = Effect.fn("SilanDeskRuntime.makeBundle")(function* (options: {
  readonly mind: SilanMind["Service"];
  readonly runtimeDbPath: string;
  readonly outletDbPath: string;
}) {
  let activeWorldFacts: PersistedDeskWorldFacts = DEFAULT_DESK_WORLD_FACTS;
  let trackedSlipIds = new Set<string>(["slip-wang"]);

  const getLiveWorld = (): LiveWorldFacts => {
    if (!activeWorldFacts.secondInstallmentPaid) {
      return { facts: { secondInstallmentPaid: false } };
    }
    const overrides: Record<
      string,
      {
        readonly recipient: string;
        readonly amount: number;
        readonly currency: string;
        readonly scope: string;
      }
    > = {};
    for (const slipId of trackedSlipIds) {
      overrides[slipId] = {
        recipient: "王经理",
        amount: 3_200,
        currency: "CNY",
        scope: "addon_quote_only_second_installment_paid",
      };
    }
    return {
      facts: {
        secondInstallmentPaid: true,
        latestReceiptNote: activeWorldFacts.latestReceiptNote,
      },
      objectiveOverrides: overrides,
    };
  };

  const outletStore = yield* Effect.acquireRelease(
    Effect.sync(() => ControlledOutlet.makeSqliteOutletStore(options.outletDbPath)),
    (store) => Effect.sync(() => store.close?.()),
  );
  const outlet = ControlledOutlet.createControlledOutlet(outletStore);

  const evolutionGate = yield* Effect.acquireRelease(
    Effect.sync(() =>
      createEvolutionAndOutletGate({
        database: options.runtimeDbPath,
        mind: options.mind,
        outlet,
        getLiveWorld,
      }),
    ),
    (gate) => gate.close,
  );

  const halfStepEngine = createHalfStepEngine({
    mind: options.mind,
    evolutionGate,
  });

  return {
    evolutionGate,
    halfStepEngine,
    syncWorldProjection: (projection: PersistedDeskProjection) => {
      activeWorldFacts = projection.worldFacts;
      trackedSlipIds = new Set(Object.keys(projection.pulseSlipsById));
    },
    resetCommittedOutletAction: (actionKey: string, nowMs: number) => {
      const existing = outletStore.get(actionKey);
      if (existing !== undefined && existing.state === "committed") {
        outletStore.upsert({
          ...existing,
          state: "not_started",
          receiptJson: null,
          updatedAt: nowMs,
        });
      }
    },
  } satisfies SilanDeskRuntimeBundle;
});

export const stagePulseSlipEntry = Effect.fn("SilanDeskRuntime.stagePulseSlip")(function* (
  runtime: SilanDeskRuntimeBundle,
  entry: PersistedPulseSlipEntry,
  nowMs: number,
) {
  const staged = yield* mapRuntimeErr("stageOutletAction")(
    runtime.evolutionGate.stageOutletAction({
      stagedId: entry.slipId,
      channel: "desk_pulse_slip",
      target: entry.target,
      draftTitle: entry.draftTitle,
      calmDraft: entry.calmDraft,
      softDraft: entry.softDraft,
      payload: buildSlipCanonicalPayload(entry),
      authorizedSnapshot: {
        recipient: entry.target,
        amount: entry.authorizedAmount,
        currency: "CNY",
        scope: entry.authorizedScope,
      },
      watchedSourceIds: entry.watchedSourceIds,
      atMs: nowMs,
    }),
  );
  return {
    ...entry,
    baselineWorldDigest: entry.baselineWorldDigest ?? staged.baseline.worldDigest,
  } satisfies PersistedPulseSlipEntry;
});

export const ensureProjectionSlipsHydrated = Effect.fn("SilanDeskRuntime.hydrateSlips")(function* (
  runtime: SilanDeskRuntimeBundle,
  mind: SilanMind["Service"],
  projection: PersistedDeskProjection,
  nowMs: number,
) {
  runtime.syncWorldProjection(projection);
  let mutated = false;
  const nextSlips: Record<string, PersistedPulseSlipEntry> = { ...projection.pulseSlipsById };

  for (const [slipId, entry] of Object.entries(projection.pulseSlipsById)) {
    const inMemory = runtime.evolutionGate.inspectStagedOutlet(slipId);
    if (inMemory === undefined || entry.baselineWorldDigest === null) {
      const stagedEntry = yield* stagePulseSlipEntry(runtime, entry, nowMs);
      if (entry.baselineWorldDigest === null) {
        nextSlips[slipId] = stagedEntry;
        mutated = true;
      }
    }
  }

  if (!mutated) return projection;
  const updated: PersistedDeskProjection = { ...projection, pulseSlipsById: nextSlips };
  runtime.syncWorldProjection(updated);
  yield* writeProjection(mind, updated, nowMs);
  return updated;
});

function toGuardSummary(outcome: HalfStepOutcome): SilanDeskHalfStepGuardSummary {
  switch (outcome.status) {
    case "retreated_private_whitespace":
      return { status: outcome.status, invariant: outcome.invariant };
    case "blocked_quota_cap":
    case "blocked_low_payload_ratio":
      return { status: outcome.status, invariant: outcome.invariant };
    case "proposed_margin_note":
      return {
        status: outcome.status,
        proposalId: outcome.proposal.proposalId,
        effectivePayloadRatio: outcome.effectivePayloadRatio,
        quotaRatioAfter: outcome.quotaRatioAfter,
      };
    case "idle_no_gap":
    case "skipped_duplicate_gap":
    case "preempted_by_foreground":
      return { status: outcome.status };
  }
}

function extractMarginCommentary(proposedContent: string, originalBlockText: string): string {
  const markerIdx = proposedContent.indexOf("【合页半步核查】");
  if (markerIdx >= 0) {
    const extracted = proposedContent.slice(markerIdx).trim();
    return `${extracted}（可对照《2025 财政年鉴表 4》复核分省专项转移支付与真实样本底数）`;
  }
  const stripped = proposedContent.replace(originalBlockText, "").trim();
  return stripped.length > 0
    ? stripped
    : "客观口径与底层分母待交叉核验，可对照已入库年鉴底表复算样本权重。";
}

export const runDeskCanvasHalfStepCheck = Effect.fn("SilanDeskRuntime.canvasHalfStepCheck")(
  function* (params: {
    readonly runtime: SilanDeskRuntimeBundle;
    readonly docId: string;
    readonly blockId: string;
    readonly blockText: string;
    readonly topicId: string;
    readonly kind: HalfStepTriggerKind;
    readonly ingestedSourceId?: string | undefined;
    readonly ingestedExcerpt?: string | undefined;
    readonly extraSystemHeader?: string | undefined;
    readonly toolSchemaBytes?: number | undefined;
    readonly nowMs: number;
  }) {
    const outcome = yield* mapRuntimeErr("halfStep.handleWorkEvent")(
      params.runtime.halfStepEngine.handleWorkEvent({
        kind: params.kind,
        docId: params.docId,
        blockId: params.blockId,
        matterId: params.topicId,
        ...(params.ingestedSourceId !== undefined
          ? { ingestedSourceId: params.ingestedSourceId }
          : {}),
        ...(params.ingestedExcerpt !== undefined
          ? { ingestedExcerpt: params.ingestedExcerpt }
          : {}),
        ...(params.extraSystemHeader !== undefined
          ? { extraSystemHeader: params.extraSystemHeader }
          : {}),
        ...(params.toolSchemaBytes !== undefined
          ? { toolSchemaBytes: params.toolSchemaBytes }
          : {}),
        atMs: params.nowMs,
      }),
    );

    const guardSummary = toGuardSummary(outcome);
    if (outcome.status !== "proposed_margin_note") {
      return { halfStepNote: undefined, marginProposalId: null, guardSummary };
    }

    const note: SilanHalfStepMarginNote = {
      id: outcome.proposal.proposalId,
      summary: "合页半步：客观口径与分母缺口核查（2px 矿物赭）",
      detail: extractMarginCommentary(outcome.proposal.proposedContent, params.blockText),
      status: "pending",
      glancePassCount: 0,
    };

    return {
      halfStepNote: note,
      marginProposalId: outcome.proposal.proposalId,
      guardSummary,
    };
  },
);
