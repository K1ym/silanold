import type { SilanWorkId } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";

import { fail } from "./delegation/workAttemptModel.ts";

export type GateStage =
  | "preparing"
  | "uploading"
  | "typecheck"
  | "lint"
  | "knip"
  | "i18n"
  | "tests"
  | "finished";

export interface WorkHostGateProgress {
  readonly workId: SilanWorkId;
  readonly phase: GateStage;
  readonly status: "running" | "completed" | "failed" | "cancelled";
  readonly logTail: string;
}

export type ReportGateProgress = (phase: GateStage, logTail?: string) => void;
type GateJob = {
  progress: WorkHostGateProgress;
  fiber?: Fiber.Fiber<unknown, unknown>;
};

export function makeWorkHostGateJobManager() {
  const jobs = new Map<SilanWorkId, GateJob>();
  const current = (workId: SilanWorkId) => jobs.get(workId)?.progress;
  const start = <A, E, R>(
    scope: Scope.Scope,
    workId: SilanWorkId,
    run: (report: ReportGateProgress) => Effect.Effect<A, E, R>,
    onProgress?: (progress: WorkHostGateProgress) => void,
  ) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (jobs.has(workId))
          return yield* fail("invalidResultState", "A gate job is already running.");
        const job: GateJob = {
          progress: { workId, phase: "preparing", status: "running", logTail: "" },
        };
        jobs.set(workId, job);
        let lastPublished = 0n;
        const publish = (next: WorkHostGateProgress) => {
          const previous = job.progress;
          job.progress = next;
          try {
            const now = process.hrtime.bigint();
            if (
              next.phase !== previous.phase ||
              next.status !== previous.status ||
              now - lastPublished >= 200_000_000n
            ) {
              lastPublished = now;
              onProgress?.(next);
            }
          } catch {
            // A consumer can disconnect while the host job continues.
          }
        };
        const report: ReportGateProgress = (phase, logTail = job.progress.logTail) =>
          publish({ ...job.progress, phase, logTail });
        report("preparing");
        const fiber = yield* Effect.suspend(() => run(report)).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              jobs.delete(workId);
              publish({
                ...job.progress,
                phase: "finished",
                status: Exit.isSuccess(exit)
                  ? "completed"
                  : Exit.hasInterrupts(exit)
                    ? "cancelled"
                    : "failed",
              });
            }),
          ),
          Effect.interruptible,
          Effect.forkIn(scope, { startImmediately: true }),
        );
        job.fiber = fiber;
        return { awaitResult: Fiber.join(fiber) };
      }),
    ).pipe(Effect.withSpan("SilanWorkHostGate.start"));

  const interruptCurrent = (workId: SilanWorkId) => {
    const fiber = jobs.get(workId)?.fiber;
    return fiber ? Fiber.interrupt(fiber).pipe(Effect.as(true)) : Effect.succeed(false);
  };

  const cancel = Effect.fn("SilanWorkHostGate.cancel")(function* (workId: SilanWorkId) {
    return yield* interruptCurrent(workId);
  });

  return { start, current, cancel, interruptCurrent };
}
