import { normalizeRelPath, type MindSqliteHandle } from "./database.ts";
import {
  SilanMindConflictError,
  SilanMindNotFoundError,
  SilanMindValidationError,
} from "./errors.ts";
import { flagSynthesesForInvalidRefs } from "./ledger.ts";
import type {
  MatterRecord,
  PlanStepInput,
  PlanStepRecord,
  PlanStepStatus,
  ReplanSignal,
  UpsertMatterInput,
} from "./schema.ts";

interface MatterRow {
  readonly matter_id: string;
  readonly title: string;
  readonly goal: string;
  readonly goal_version: number;
  readonly status: "active" | "parked" | "done" | "archived";
  readonly due_at: number | null;
  readonly created_at: number;
  readonly updated_at: number;
}

interface PlanStepRow {
  readonly step_id: string;
  readonly matter_id: string;
  readonly seq: number;
  readonly title: string;
  readonly assumption: string;
  readonly check_condition: string;
  readonly depends_on_json: string;
  readonly root_id: string | null;
  readonly artifact_rel_path: string | null;
  readonly status: PlanStepStatus;
  readonly evidence_source_id: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

const mapMatterRow = (row: MatterRow): MatterRecord => ({
  matterId: row.matter_id,
  title: row.title,
  goal: row.goal,
  goalVersion: row.goal_version,
  status: row.status,
  dueAt: row.due_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapPlanStepRow = (row: PlanStepRow): PlanStepRecord => ({
  stepId: row.step_id,
  matterId: row.matter_id,
  seq: row.seq,
  title: row.title,
  assumption: row.assumption,
  checkCondition: row.check_condition,
  dependsOn: JSON.parse(row.depends_on_json) as ReadonlyArray<string>,
  rootId: row.root_id,
  artifactRelPath: row.artifact_rel_path,
  status: row.status,
  evidenceSourceId: row.evidence_source_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const getMatter = (handle: MindSqliteHandle, matterId: string): MatterRecord => {
  const row = handle.queryGet<MatterRow>("SELECT * FROM matters WHERE matter_id = ?", matterId);
  if (row === undefined) {
    throw new SilanMindNotFoundError({ entityKind: "matter", entityId: matterId });
  }
  return mapMatterRow(row);
};

export const upsertMatter = (handle: MindSqliteHandle, input: UpsertMatterInput): MatterRecord => {
  const title = input.title.trim();
  const goal = input.goal.trim();
  if (input.matterId.trim().length === 0 || title.length === 0 || goal.length === 0) {
    throw new SilanMindValidationError({ operation: "upsertMatter", field: "titleOrGoal" });
  }
  return handle.inTransaction("upsertMatter", () => {
    const existing = handle.queryGet<MatterRow>(
      "SELECT * FROM matters WHERE matter_id = ?",
      input.matterId,
    );

    if (existing === undefined) {
      handle.execute(
        `INSERT INTO matters
          (matter_id, title, goal, goal_version, written_by_actor, status, due_at, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        input.matterId,
        title,
        goal,
        input.actor,
        input.status ?? "active",
        input.dueAt ?? null,
        input.atMs,
        input.atMs,
      );
    } else {
      const nextVersion =
        existing.goal === goal ? existing.goal_version : existing.goal_version + 1;
      const nextStatus = input.status ?? existing.status;
      const nextDueAt = input.dueAt === undefined ? existing.due_at : input.dueAt;
      handle.execute(
        `UPDATE matters
         SET title = ?, goal = ?, goal_version = ?, written_by_actor = ?, status = ?, due_at = ?, updated_at = ?
         WHERE matter_id = ?`,
        title,
        goal,
        nextVersion,
        input.actor,
        nextStatus,
        nextDueAt,
        input.atMs,
        input.matterId,
      );
    }

    const saved = getMatter(handle, input.matterId);
    handle.appendOpLog("matter", input.matterId, saved, input.atMs);
    return saved;
  });
};

export const listPlanSteps = (
  handle: MindSqliteHandle,
  matterId: string,
): ReadonlyArray<PlanStepRecord> =>
  handle
    .queryAll<PlanStepRow>(
      "SELECT * FROM plan_steps WHERE matter_id = ? ORDER BY seq ASC, step_id ASC",
      matterId,
    )
    .map(mapPlanStepRow);

export const getPlanStep = (handle: MindSqliteHandle, stepId: string): PlanStepRecord => {
  const row = handle.queryGet<PlanStepRow>("SELECT * FROM plan_steps WHERE step_id = ?", stepId);
  if (row === undefined) {
    throw new SilanMindNotFoundError({ entityKind: "plan_step", entityId: stepId });
  }
  return mapPlanStepRow(row);
};

export const addPlanSteps = (
  handle: MindSqliteHandle,
  input: {
    readonly matterId: string;
    readonly steps: ReadonlyArray<PlanStepInput>;
    readonly atMs: number;
  },
): ReadonlyArray<PlanStepRecord> =>
  handle.inTransaction("addPlanSteps", () => {
    getMatter(handle, input.matterId);

    for (const step of input.steps) {
      if (step.title.trim().length === 0 || step.assumption.trim().length === 0) {
        throw new SilanMindValidationError({ operation: "addPlanSteps", field: "step" });
      }
      const dependsOn = [...new Set(step.dependsOn ?? [])];
      const relPath =
        step.artifactRelPath === undefined ? null : normalizeRelPath(step.artifactRelPath);
      handle.execute(
        `INSERT INTO plan_steps (
          step_id, matter_id, seq, title, assumption, check_condition,
          depends_on_json, root_id, artifact_rel_path, status, evidence_source_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
        step.stepId,
        input.matterId,
        step.seq,
        step.title.trim(),
        step.assumption.trim(),
        step.checkCondition.trim(),
        JSON.stringify(dependsOn),
        step.rootId ?? null,
        relPath,
        input.atMs,
        input.atMs,
      );
      handle.appendOpLog(
        "plan_step",
        step.stepId,
        {
          stepId: step.stepId,
          matterId: input.matterId,
          seq: step.seq,
          assumption: step.assumption.trim(),
          dependsOn,
          rootId: step.rootId ?? null,
          artifactRelPath: relPath,
          status: "pending",
        },
        input.atMs,
      );
    }

    return listPlanSteps(handle, input.matterId);
  });

export const verifyPlanStep = (
  handle: MindSqliteHandle,
  input: {
    readonly stepId: string;
    readonly rootId?: string | undefined;
    readonly artifactRelPath?: string | undefined;
    readonly evidenceSourceId?: string | undefined;
    readonly atMs: number;
  },
): PlanStepRecord =>
  handle.inTransaction("verifyPlanStep", () => {
    const existing = getPlanStep(handle, input.stepId);
    if (existing.status === "frozen_by_refutation" || existing.status === "refuted") {
      throw new SilanMindConflictError({
        operation: "verifyPlanStep",
        entityId: input.stepId,
        conflictKind: "step_frozen_or_refuted",
      });
    }
    const nextRootId = input.rootId ?? existing.rootId;
    const nextRelPath =
      input.artifactRelPath === undefined
        ? existing.artifactRelPath
        : normalizeRelPath(input.artifactRelPath);
    const nextEvidence = input.evidenceSourceId ?? existing.evidenceSourceId;

    handle.execute(
      `UPDATE plan_steps
       SET status = 'verified', root_id = ?, artifact_rel_path = ?, evidence_source_id = ?, updated_at = ?
       WHERE step_id = ?`,
      nextRootId,
      nextRelPath,
      nextEvidence,
      input.atMs,
      input.stepId,
    );

    const updated = getPlanStep(handle, input.stepId);
    handle.appendOpLog("plan_step_verify", input.stepId, updated, input.atMs);
    return updated;
  });

export const refuteStepAssumption = (
  handle: MindSqliteHandle,
  input: {
    readonly stepId: string;
    readonly evidenceSourceId: string;
    readonly atMs: number;
  },
): ReplanSignal =>
  handle.inTransaction("refuteStepAssumption", () => {
    const target = getPlanStep(handle, input.stepId);
    const matter = getMatter(handle, target.matterId);

    handle.execute(
      `UPDATE plan_steps
       SET status = 'refuted', evidence_source_id = ?, updated_at = ?
       WHERE step_id = ?`,
      input.evidenceSourceId,
      input.atMs,
      input.stepId,
    );

    const allSteps = listPlanSteps(handle, target.matterId);
    const queue: Array<string> = [input.stepId];
    const downstreamSet = new Set<string>();

    while (queue.length > 0) {
      const currentId = queue.shift();
      if (currentId === undefined) break;
      for (const candidate of allSteps) {
        if (
          candidate.stepId !== input.stepId &&
          !downstreamSet.has(candidate.stepId) &&
          candidate.dependsOn.includes(currentId)
        ) {
          downstreamSet.add(candidate.stepId);
          queue.push(candidate.stepId);
        }
      }
    }

    const frozenStepIds: Array<string> = [];
    for (const step of allSteps) {
      if (downstreamSet.has(step.stepId) && step.status === "pending") {
        handle.execute(
          `UPDATE plan_steps
           SET status = 'frozen_by_refutation', updated_at = ?
           WHERE step_id = ? AND status = 'pending'`,
          input.atMs,
          step.stepId,
        );
        frozenStepIds.push(step.stepId);
      }
    }

    const refreshed = listPlanSteps(handle, target.matterId);
    const preservedVerifiedSteps = refreshed
      .filter((step) => step.status === "verified")
      .map((step) => ({
        stepId: step.stepId,
        seq: step.seq,
        title: step.title,
        rootId: step.rootId,
        artifactRelPath: step.artifactRelPath,
      }));

    flagSynthesesForInvalidRefs(handle, new Set([input.stepId]), input.atMs);

    const signal: ReplanSignal = {
      matterId: target.matterId,
      goal: matter.goal,
      refutedStepId: input.stepId,
      refutedAssumption: target.assumption,
      evidenceSourceId: input.evidenceSourceId,
      frozenStepIds,
      preservedVerifiedSteps,
      at: input.atMs,
    };

    handle.appendOpLog("plan_step_refuted", input.stepId, signal, input.atMs);
    return signal;
  });

export const replanFrozenSteps = (
  handle: MindSqliteHandle,
  input: {
    readonly matterId: string;
    readonly newSteps: ReadonlyArray<PlanStepInput>;
    readonly atMs: number;
  },
): ReadonlyArray<PlanStepRecord> =>
  handle.inTransaction("replanFrozenSteps", () => {
    getMatter(handle, input.matterId);
    handle.execute(
      `UPDATE plan_steps
       SET status = 'replanned', updated_at = ?
       WHERE matter_id = ? AND status IN ('refuted', 'frozen_by_refutation')`,
      input.atMs,
      input.matterId,
    );

    return addPlanSteps(handle, {
      matterId: input.matterId,
      steps: input.newSteps,
      atMs: input.atMs,
    });
  });
