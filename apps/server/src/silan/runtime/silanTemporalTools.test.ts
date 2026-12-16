import { IsoDateTime } from "@t3tools/contracts";
import { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryTemporalFacet,
  type SilanMemoryReminderState,
} from "@t3tools/contracts/silan/temporal";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { formatReminderForModel, formatTemporalForModel } from "./silanTemporalTools.ts";

const decodeFacet = Schema.decodeUnknownSync(SilanMemoryTemporalFacet);

const facet = (overrides: {
  readonly reminderState: SilanMemoryReminderState;
  readonly remindAt: string | null;
  readonly snoozedUntil?: string;
}): SilanMemoryTemporalFacet =>
  decodeFacet({
    lineageId: SilanMemoryId.make("mem-reminder"),
    timeStatus: "todo",
    startAt: null,
    endAt: null,
    dueAt: "2026-12-18T09:00:00.000Z",
    allDay: false,
    timezone: "Asia/Shanghai",
    fuzzyWhen: null,
    recurrence: null,
    nextStep: null,
    remindAt: overrides.remindAt,
    snoozedUntil: overrides.snoozedUntil ?? null,
    nextRemindAt: overrides.remindAt,
    reminderState: overrides.reminderState,
    lastFiredAt: null,
    completedAt: null,
    occurrenceIndex: 0,
    migratedFromSpaceId: null,
    sortAt: null,
    updatedAt: IsoDateTime.make("2026-12-16T09:00:00.000Z"),
    overdue: false,
  });

describe("honest reminder delivery for the model", () => {
  it("states that a persisted reminder alerts only while Silan is open when no push channel exists", () => {
    const formatted = formatTemporalForModel(
      facet({ reminderState: "armed", remindAt: "2026-12-18T08:30:00.000Z" }),
    );
    expect(formatted.reminder).toEqual({
      saved: true,
      alertsAt: "2026-12-18T08:30:00.000Z",
      delivery: "inAppOnly",
      note: expect.stringContaining("no phone or system alarm is set"),
    });
    expect(formatted.reminder?.note).toContain("do not say an alarm will ring");
  });

  it.each([
    { name: "no reminder requested", reminderState: "none", remindAt: null },
    {
      name: "reminder already fired",
      reminderState: "fired",
      remindAt: "2026-12-18T08:30:00.000Z",
    },
    {
      name: "reminder dismissed",
      reminderState: "dismissed",
      remindAt: "2026-12-18T08:30:00.000Z",
    },
  ] as const)("never reports a pending reminder when $name", ({ reminderState, remindAt }) => {
    const formatted = formatTemporalForModel(facet({ reminderState, remindAt }));
    expect(formatted).not.toHaveProperty("reminder");
  });

  it("uses the snooze time and reports a background channel only when one is registered", () => {
    const snoozed = facet({
      reminderState: "snoozed",
      remindAt: "2026-12-18T08:30:00.000Z",
      snoozedUntil: "2026-12-18T10:00:00.000Z",
    });
    expect(formatReminderForModel(snoozed)?.alertsAt).toBe("2026-12-18T10:00:00.000Z");
    expect(formatReminderForModel(snoozed)?.delivery).toBe("inAppOnly");
    expect(formatReminderForModel(snoozed, { backgroundPush: true })).toEqual({
      saved: true,
      alertsAt: "2026-12-18T10:00:00.000Z",
      delivery: "backgroundPush",
      note: expect.stringContaining("even when Silan is closed"),
    });
  });
});
