import type { SilanMemoryReminderPayload } from "@t3tools/contracts/silan/temporal";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Scheduler } from "../ports/HostPort.ts";
import { SilanService } from "../runtime/SilanService.ts";
import { SilanMemoryTemporal } from "./SilanMemoryTemporal.ts";

export interface SilanDueRemindersSweepResult {
  readonly firedCount: number;
  readonly ownerCount: number;
  readonly reminders: ReadonlyArray<SilanMemoryReminderPayload>;
}

const make = Effect.gen(function* () {
  const temporal = yield* SilanMemoryTemporal;
  const silanService = yield* SilanService;

  const runDueReminders = Effect.fn("SilanReminderService.runDueReminders")(function* (
    nowIso?: string,
  ): Effect.fn.Return<SilanDueRemindersSweepResult> {
    const groups = yield* temporal.claimDueReminders(nowIso);
    const allReminders: SilanMemoryReminderPayload[] = [];
    for (const group of groups) {
      if (group.reminders.length === 0) continue;
      yield* silanService.publishMemoryRemindersFired(group.owner, group.reminders);
      allReminders.push(...group.reminders);
    }
    return {
      firedCount: allReminders.length,
      ownerCount: groups.length,
      reminders: allReminders,
    };
  });

  const scheduler = Option.getOrUndefined(yield* Effect.serviceOption(Scheduler.Scheduler));
  if (scheduler !== undefined) {
    yield* scheduler.register("silan-memory-reminders", runDueReminders().pipe(Effect.asVoid));
  }

  return { runDueReminders };
});

export class SilanReminderService extends Context.Service<
  SilanReminderService,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanReminderService") {}

export const layer = Layer.effect(SilanReminderService, make);
