import type { MindSqliteHandle } from "./database.ts";
import {
  SilanMindConflictError,
  SilanMindNotFoundError,
  SilanMindValidationError,
} from "./errors.ts";
import type {
  CompetingView,
  LivingSynthesis,
  RenderSynthesisHandoffOptions,
  RequiredPremise,
  SynthesisFlip,
  SynthesisPatch,
} from "./schema.ts";

interface SynthesisRow {
  readonly matter_id: string;
  readonly version: number;
  readonly core_question: string;
  readonly competing_views_json: string;
  readonly required_premises_json: string;
  readonly open_gaps_json: string;
  readonly flip_history_json: string;
  readonly needs_review: number;
  readonly updated_at: number;
}

const mapSynthesisRow = (row: SynthesisRow): LivingSynthesis => ({
  matterId: row.matter_id,
  version: row.version,
  coreQuestion: row.core_question,
  competingViews: JSON.parse(row.competing_views_json) as ReadonlyArray<CompetingView>,
  requiredPremises: JSON.parse(row.required_premises_json) as ReadonlyArray<RequiredPremise>,
  openGaps: JSON.parse(row.open_gaps_json) as ReadonlyArray<string>,
  flipHistory: JSON.parse(row.flip_history_json) as ReadonlyArray<SynthesisFlip>,
  needsReview: row.needs_review === 1,
  updatedAt: row.updated_at,
});

const isRefInvalidInLedger = (handle: MindSqliteHandle, refId: string): boolean => {
  const retractedSource = handle.queryGet<{ readonly hit?: number }>(
    "SELECT 1 AS hit FROM sources WHERE source_id = ? AND retracted_at IS NOT NULL",
    refId,
  );
  if (retractedSource?.hit === 1) return true;

  const inactiveBelief = handle.queryGet<{ readonly hit?: number }>(
    "SELECT 1 AS hit FROM beliefs WHERE belief_id = ? AND status != 'active'",
    refId,
  );
  return inactiveBelief?.hit === 1;
};

const normalizePremises = (
  handle: MindSqliteHandle,
  premises: ReadonlyArray<RequiredPremise>,
): ReadonlyArray<RequiredPremise> =>
  premises.map((premise) => {
    if (premise.premiseId.trim().length === 0 || premise.text.trim().length === 0) {
      throw new SilanMindValidationError({
        operation: "applySynthesisPatch",
        field: "requiredPremises",
      });
    }
    const distinctRefs = [...new Set(premise.sourceRefs)];
    if (premise.supportKind === "multi" && distinctRefs.length < 2) {
      throw new SilanMindValidationError({
        operation: "applySynthesisPatch",
        field: "requiredPremises.supportKind",
      });
    }
    const ledgerInvalid =
      isRefInvalidInLedger(handle, premise.premiseId) ||
      distinctRefs.some((refId) => isRefInvalidInLedger(handle, refId));
    const invalidated = premise.invalidated === true || ledgerInvalid;
    return {
      premiseId: premise.premiseId.trim(),
      text: premise.text.trim(),
      supportKind: premise.supportKind,
      sourceRefs: distinctRefs,
      ...(invalidated ? { invalidated: true } : {}),
    };
  });

const validateViews = (views: ReadonlyArray<CompetingView>): ReadonlyArray<CompetingView> =>
  views.map((view) => {
    if (view.label.trim().length === 0 || view.summary.trim().length === 0) {
      throw new SilanMindValidationError({
        operation: "applySynthesisPatch",
        field: "competingViews",
      });
    }
    return {
      label: view.label.trim(),
      summary: view.summary.trim(),
      supportingRefs: [...new Set(view.supportingRefs)],
      refutingRefs: [...new Set(view.refutingRefs)],
    };
  });

export const getSynthesis = (
  handle: MindSqliteHandle,
  matterId: string,
): LivingSynthesis | null => {
  const row = handle.queryGet<SynthesisRow>(
    "SELECT * FROM syntheses WHERE matter_id = ?",
    matterId,
  );
  return row === undefined ? null : mapSynthesisRow(row);
};

export const applySynthesisPatch = (
  handle: MindSqliteHandle,
  matterId: string,
  patch: SynthesisPatch,
): LivingSynthesis => {
  if (matterId.trim().length === 0) {
    throw new SilanMindValidationError({ operation: "applySynthesisPatch", field: "matterId" });
  }
  return handle.inTransaction("applySynthesisPatch", () => {
    const existing = getSynthesis(handle, matterId);
    const currentVersion = existing?.version ?? 0;

    if (patch.expectedVersion !== undefined && patch.expectedVersion !== currentVersion) {
      throw new SilanMindConflictError({
        operation: "applySynthesisPatch",
        entityId: matterId,
        conflictKind: "version_mismatch",
      });
    }

    const coreQuestion = (patch.coreQuestion ?? existing?.coreQuestion ?? "").trim();
    if (coreQuestion.length === 0) {
      throw new SilanMindValidationError({
        operation: "applySynthesisPatch",
        field: "coreQuestion",
      });
    }

    const competingViews = validateViews(patch.competingViews ?? existing?.competingViews ?? []);
    const requiredPremises = normalizePremises(
      handle,
      patch.requiredPremises ?? existing?.requiredPremises ?? [],
    );
    const openGaps = (patch.openGaps ?? existing?.openGaps ?? [])
      .map((gap) => gap.trim())
      .filter((gap) => gap.length > 0);

    const baseFlips = patch.flipHistory ?? existing?.flipHistory ?? [];
    const flipHistory =
      patch.appendFlip === undefined ? [...baseFlips] : [...baseFlips, patch.appendFlip];

    const nextVersion = currentVersion + 1;
    const needsReview = requiredPremises.some((premise) => premise.invalidated === true);

    const snapshot: LivingSynthesis = {
      matterId,
      version: nextVersion,
      coreQuestion,
      competingViews,
      requiredPremises,
      openGaps,
      flipHistory,
      needsReview,
      updatedAt: patch.atMs,
    };

    handle.execute(
      `INSERT INTO syntheses
        (matter_id, version, core_question, competing_views_json, required_premises_json, open_gaps_json, flip_history_json, needs_review, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (matter_id) DO UPDATE SET
         version = excluded.version,
         core_question = excluded.core_question,
         competing_views_json = excluded.competing_views_json,
         required_premises_json = excluded.required_premises_json,
         open_gaps_json = excluded.open_gaps_json,
         flip_history_json = excluded.flip_history_json,
         needs_review = excluded.needs_review,
         updated_at = excluded.updated_at`,
      matterId,
      nextVersion,
      coreQuestion,
      JSON.stringify(competingViews),
      JSON.stringify(requiredPremises),
      JSON.stringify(openGaps),
      JSON.stringify(flipHistory),
      needsReview ? 1 : 0,
      patch.atMs,
    );

    handle.execute(
      `INSERT INTO synthesis_versions (matter_id, version, snapshot_json, created_at)
       VALUES (?, ?, ?, ?)`,
      matterId,
      nextVersion,
      JSON.stringify(snapshot),
      patch.atMs,
    );

    handle.appendOpLog("synthesis", matterId, snapshot, patch.atMs);
    return snapshot;
  });
};

const truncateUtf8 = (input: string, maxBytes: number): string => {
  if (Buffer.byteLength(input, "utf8") <= maxBytes) return input;
  const suffix = "\n...[truncated]";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let acc = "";
  let used = 0;
  for (const ch of input) {
    const len = Buffer.byteLength(ch, "utf8");
    if (used + len > budget) break;
    acc += ch;
    used += len;
  }
  return `${acc}${suffix}`;
};

export const renderSynthesisHandoff = (
  handle: MindSqliteHandle,
  matterId: string,
  options?: RenderSynthesisHandoffOptions,
): string => {
  const synthesis = getSynthesis(handle, matterId);
  if (synthesis === null) {
    throw new SilanMindNotFoundError({ entityKind: "synthesis", entityId: matterId });
  }
  const maxBytes = Math.max(256, options?.maxBytes ?? 4096);
  const lines: Array<string> = [
    `[LIVING_SYNTHESIS] matter=${synthesis.matterId} v=${synthesis.version}${synthesis.needsReview ? " [NEEDS_REVIEW]" : ""}`,
    `Question: ${synthesis.coreQuestion}`,
  ];

  if (synthesis.competingViews.length > 0) {
    lines.push("Views:");
    for (const view of synthesis.competingViews) {
      const sup = view.supportingRefs.join(",") || "none";
      const ref = view.refutingRefs.join(",") || "none";
      lines.push(`- ${view.label}: ${view.summary} (+[${sup}] -[${ref}])`);
    }
  }

  if (synthesis.requiredPremises.length > 0) {
    lines.push("Premises:");
    for (const premise of synthesis.requiredPremises) {
      const flag = premise.invalidated === true ? "INVALIDATED" : "VALID";
      const refs = premise.sourceRefs.join(",") || "none";
      lines.push(
        `- [${flag}][${premise.supportKind}] (${premise.premiseId}) ${premise.text} <- [${refs}]`,
      );
    }
  }

  if (synthesis.openGaps.length > 0) {
    lines.push("OpenGaps:");
    for (const gap of synthesis.openGaps) lines.push(`- ${gap}`);
  }

  if (synthesis.flipHistory.length > 0) {
    lines.push("Flips:");
    for (const flip of synthesis.flipHistory.slice(-3)) {
      lines.push(
        `- ${flip.fromView} -> ${flip.toView} (src=${flip.triggerSourceId}): ${flip.reason}`,
      );
    }
  }

  return truncateUtf8(lines.join("\n"), maxBytes);
};
